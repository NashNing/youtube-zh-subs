/**
 * YouTube 中文字幕 (Shadowrocket) - Client-side Google Translate Script (v2.0.0)
 *
 * Pure ES/JSC script (zero Web-only globals: no URL, URLSearchParams,
 * TextEncoder, TextDecoder, fetch, crypto, or BigInt).
 *
 * Translates YouTube's original /api/timedtext response directly via Google Translate
 * (no sw.js cookies, no YouTube tlang parameter, zero anti-bot rejection).
 * Supports both pure Chinese (DualSub=false) and bilingual (DualSub=true) output.
 *
 * Supported formats:
 *  - json3 (normal & kind=asr)
 *  - XML srv3 / <timedtext> (normal & kind=asr)
 *  - XML srv1 / <transcript>
 *  - WebVTT (WEBVTT)
 */
(function () {
	"use strict";

	// ======================== Config & Logging ========================

	var DEFAULTS = {
		TargetLang: "zh-Hans",
		AutoTranslate: true,
		DualSub: false,
		Position: "Reverse", // Reverse = 中文在上，Forward = 原文在上
		LogLevel: "WARN",
	};

	var LOG_LEVELS = {
		OFF: 0,
		ERROR: 1,
		WARN: 2,
		INFO: 3,
		DEBUG: 4,
	};

	var MAX_BATCH_CUES = 70;
	var MAX_BATCH_CHARS = 4200;
	var MAX_CONCURRENCY = 2;
	var TRANSLATE_UA =
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
	var GOOGLE_APP_UA =
		"GoogleTranslate/6.29.59279 (iPhone; iOS 15.4; en; iPhone14,2)";

	var ENDPOINTS = [
		{
			name: "clients5",
			parser: "dict",
			ua: TRANSLATE_UA,
			buildUrl: function (tl) {
				return "https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=" + encodeURIComponent(tl);
			},
		},
		{
			name: "googleapis-t",
			parser: "dict",
			ua: TRANSLATE_UA,
			buildUrl: function (tl) {
				return "https://translate.googleapis.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=" + encodeURIComponent(tl);
			},
		},
		{
			name: "google-it",
			parser: "dj",
			ua: GOOGLE_APP_UA,
			buildUrl: function (tl) {
				return "https://translate.google.com/translate_a/single?client=it&dt=t&dj=1&sl=auto&tl=" + encodeURIComponent(tl);
			},
		},
		{
			name: "gtx",
			parser: "gtx",
			ua: TRANSLATE_UA,
			buildUrl: function (tl) {
				return "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=" + encodeURIComponent(tl) + "&dt=t";
			},
		},
	];

	function stripQuotes(str) {
		return String(str || "").replace(/^[\s"']+|[\s"']+$/g, "");
	}

	function parseBool(val, fallback) {
		if (typeof val === "boolean") return val;
		var s = String(val).trim().toLowerCase();
		if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
		if (s === "false" || s === "0" || s === "no" || s === "off") return false;
		return fallback;
	}

	function parseArgs(raw) {
		var out = {
			TargetLang: DEFAULTS.TargetLang,
			AutoTranslate: DEFAULTS.AutoTranslate,
			DualSub: DEFAULTS.DualSub,
			Position: DEFAULTS.Position,
			LogLevel: DEFAULTS.LogLevel,
		};
		if (typeof raw !== "string" || !raw.trim()) return out;
		var parts = raw.split("&");
		for (var i = 0; i < parts.length; i++) {
			var part = parts[i];
			if (!part) continue;
			var eq = part.indexOf("=");
			if (eq === -1) continue;
			var key = part.slice(0, eq).trim();
			var val = stripQuotes(part.slice(eq + 1).trim());
			if (/^\{\{\{.*\}\}\}$/.test(val) || val === "") continue;
			switch (key) {
				case "TargetLang":
					if (/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(val)) {
						out.TargetLang = val;
					}
					break;
				case "AutoTranslate":
					out.AutoTranslate = parseBool(val, DEFAULTS.AutoTranslate);
					break;
				case "DualSub":
					out.DualSub = parseBool(val, DEFAULTS.DualSub);
					break;
				case "Position":
					if (val === "Forward" || val === "Reverse") out.Position = val;
					break;
				case "LogLevel": {
					var lvl = val.toUpperCase();
					if (Object.prototype.hasOwnProperty.call(LOG_LEVELS, lvl)) out.LogLevel = lvl;
					break;
				}
			}
		}
		return out;
	}

	var Settings = parseArgs(typeof $argument === "string" ? $argument : "");
	var currentLogLevel = LOG_LEVELS[Settings.LogLevel];
	if (typeof currentLogLevel !== "number") currentLogLevel = LOG_LEVELS.WARN;

	function logAt(level, prefix, args) {
		if (currentLogLevel < level) return;
		var parts = ["[YTZhSubs-Tr] " + prefix];
		for (var i = 0; i < args.length; i++) {
			var item = args[i];
			if (item && typeof item === "object") {
				if (item.message && item.stack) parts.push(item.message);
				else {
					try {
						parts.push(JSON.stringify(item));
					} catch (_) {
						parts.push(String(item));
					}
				}
			} else {
				parts.push(String(item));
			}
		}
		console.log(parts.join(" "));
	}

	var Logger = {
		error: function () { logAt(LOG_LEVELS.ERROR, "ERROR", arguments); },
		warn: function () { logAt(LOG_LEVELS.WARN, "WARN", arguments); },
		info: function () { logAt(LOG_LEVELS.INFO, "INFO", arguments); },
		debug: function () { logAt(LOG_LEVELS.DEBUG, "DEBUG", arguments); },
	};

	function notifyDebug(subtitle, body) {
		if (Settings.LogLevel !== "DEBUG") return;
		try {
			if (typeof $notification !== "undefined" && $notification && typeof $notification.post === "function") {
				$notification.post("YTZhSubs DEBUG", String(subtitle || ""), String(body || ""));
			}
		} catch (_) {}
	}

	// ======================== Safe $done & Helpers ========================

	var finished = false;
	function finish(result) {
		if (finished) return;
		finished = true;
		$done(result || {});
	}

	function safeDecode(s) {
		try {
			return decodeURIComponent(s.replace(/\+/g, " "));
		} catch (_) {
			return s;
		}
	}

	function parseQuery(urlStr) {
		var hashIdx = urlStr.indexOf("#");
		var withoutHash = hashIdx >= 0 ? urlStr.slice(0, hashIdx) : urlStr;
		var qIdx = withoutHash.indexOf("?");
		var rawQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : "";
		var map = {};
		if (rawQuery) {
			var pairs = rawQuery.split("&");
			for (var i = 0; i < pairs.length; i++) {
				var p = pairs[i];
				if (!p) continue;
				var eq = p.indexOf("=");
				if (eq >= 0) {
					var k = safeDecode(p.slice(0, eq));
					if (!Object.prototype.hasOwnProperty.call(map, k)) {
						map[k] = safeDecode(p.slice(eq + 1));
					}
				}
			}
		}
		return map;
	}

	function getHeader(headers, name) {
		if (!headers) return undefined;
		var target = name.toLowerCase();
		for (var k in headers) {
			if (Object.prototype.hasOwnProperty.call(headers, k) && k.toLowerCase() === target) {
				return headers[k];
			}
		}
		return undefined;
	}

	function isChinese(code) {
		return /^zh($|[-_])/i.test(code || "");
	}

	function mapGoogleTargetLang(code) {
		var lower = String(code || "zh-Hans").toLowerCase();
		if (lower === "zh-hans" || lower === "zh-cn" || lower === "zh") return "zh-CN";
		if (lower === "zh-hant" || lower === "zh-tw" || lower === "zh-hk") return "zh-TW";
		return code;
	}

	function normalizeCueLine(str) {
		return String(str || "").replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
	}

	function formatCueOutput(origText, transText) {
		var o = String(origText || "").trim();
		var t = String(transText || "").trim();
		if (!t) return o;
		if (!Settings.DualSub) return t;
		if (!o || o === t) return t;
		return Settings.Position === "Forward" ? o + "\n" + t : t + "\n" + o;
	}

	// ======================== XML & Format Helpers ========================

	function decodeXmlEntities(str) {
		if (!str) return "";
		return str
			.replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) {
				return String.fromCharCode(parseInt(hex, 16));
			})
			.replace(/&#([0-9]+);/g, function (_, dec) {
				return String.fromCharCode(parseInt(dec, 10));
			})
			.replace(/&quot;/g, '"')
			.replace(/&apos;/g, "'")
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&amp;/g, "&");
	}

	function escapeXml(str) {
		return String(str)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function stripTags(str) {
		return str.replace(/<[^>]*>/g, "");
	}

	function detectFormat(contentType, fmtParam, body) {
		var ct = String(contentType || "").split(";")[0].trim().toLowerCase();
		var fmt = String(fmtParam || "").toLowerCase();
		if (ct === "application/json" || ct === "text/json" || fmt === "json3") return "json3";
		if (ct === "text/vtt" || ct === "application/vtt" || fmt === "vtt") return "vtt";
		var head = String(body || "").replace(/^\uFEFF/, "").trim().slice(0, 200);
		if (head.charAt(0) === "{") return "json3";
		if (/^WEBVTT\b/i.test(head)) return "vtt";
		if (/<timedtext\b/i.test(head)) return "srv3";
		if (/<transcript\b/i.test(head)) return "srv1";
		if (fmt === "srv3") return "srv3";
		if (fmt === "srv1") return "srv1";
		return "unknown";
	}

	// ======================== Format Parsers & Rebuilders ========================

	function parseJson3(body, kind) {
		var doc = JSON.parse(body);
		if (!doc || !Array.isArray(doc.events)) return null;
		var isAsr = kind === "asr";
		var cues = [];
		for (var i = 0; i < doc.events.length; i++) {
			var ev = doc.events[i];
			if (!ev || !Array.isArray(ev.segs)) continue;
			var rawText = "";
			for (var s = 0; s < ev.segs.length; s++) {
				rawText += ev.segs[s] && ev.segs[s].utf8 ? ev.segs[s].utf8 : "";
			}
			var line = normalizeCueLine(rawText);
			if (!line) continue;
			if (isAsr) delete ev.wWinId;
			cues.push({ ev: ev, orig: line });
		}
		return {
			cues: cues,
			build: function (translated) {
				for (var i = 0; i < cues.length; i++) {
					cues[i].ev.segs = [{ utf8: formatCueOutput(cues[i].orig, translated[i]) }];
				}
				return JSON.stringify(doc);
			},
		};
	}

	function parseSrv3(body, kind) {
		var xml = body;
		if (kind === "asr") {
			xml = xml.replace(/<wp\b([^>]*)>/gi, function (whole, attrs) {
				if (/\brc\s*=\s*(?:"[^"]*"|'[^']*')/i.test(attrs)) {
					return "<wp" + attrs.replace(/\brc\s*=\s*(?:"[^"]*"|'[^']*')/i, 'rc="1"') + ">";
				}
				return whole;
			});
		}
		var re = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
		var items = [];
		var cues = [];
		var m;
		while ((m = re.exec(xml)) !== null) {
			var orig = normalizeCueLine(decodeXmlEntities(stripTags(m[2])));
			var item = {
				start: m.index,
				end: m.index + m[0].length,
				attrs: m[1],
				orig: orig,
				cueIdx: -1,
			};
			if (orig) {
				item.cueIdx = cues.length;
				cues.push({ orig: orig });
			}
			items.push(item);
		}
		if (!cues.length) return null;
		return {
			cues: cues,
			build: function (translated) {
				var out = "";
				var cursor = 0;
				for (var i = 0; i < items.length; i++) {
					var it = items[i];
					out += xml.slice(cursor, it.start);
					if (it.cueIdx >= 0) {
						out += "<p" + it.attrs + ">" + escapeXml(formatCueOutput(it.orig, translated[it.cueIdx])) + "</p>";
					} else {
						out += xml.slice(it.start, it.end);
					}
					cursor = it.end;
				}
				out += xml.slice(cursor);
				return out;
			},
		};
	}

	function parseSrv1(body) {
		var re = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
		var items = [];
		var cues = [];
		var m;
		while ((m = re.exec(body)) !== null) {
			var orig = normalizeCueLine(decodeXmlEntities(stripTags(m[2])));
			var item = {
				start: m.index,
				end: m.index + m[0].length,
				attrs: m[1],
				orig: orig,
				cueIdx: -1,
			};
			if (orig) {
				item.cueIdx = cues.length;
				cues.push({ orig: orig });
			}
			items.push(item);
		}
		if (!cues.length) return null;
		return {
			cues: cues,
			build: function (translated) {
				var out = "";
				var cursor = 0;
				for (var i = 0; i < items.length; i++) {
					var it = items[i];
					out += body.slice(cursor, it.start);
					if (it.cueIdx >= 0) {
						out += "<text" + it.attrs + ">" + escapeXml(formatCueOutput(it.orig, translated[it.cueIdx])) + "</text>";
					} else {
						out += body.slice(it.start, it.end);
					}
					cursor = it.end;
				}
				out += body.slice(cursor);
				return out;
			},
		};
	}

	function parseVtt(body) {
		var normalized = body.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
		var blocks = normalized.split(/\n{2,}/);
		var cues = [];
		for (var i = 0; i < blocks.length; i++) {
			var lines = blocks[i].split("\n");
			var timeIdx = -1;
			for (var j = 0; j < lines.length; j++) {
				if (lines[j].indexOf("-->") >= 0) {
					timeIdx = j;
					break;
				}
			}
			if (timeIdx < 0) continue;
			var orig = normalizeCueLine(lines.slice(timeIdx + 1).join(" "));
			if (!orig) continue;
			cues.push({
				blockIndex: i,
				headerLines: lines.slice(0, timeIdx + 1),
				orig: orig,
			});
		}
		if (!cues.length) return null;
		return {
			cues: cues,
			build: function (translated) {
				for (var i = 0; i < cues.length; i++) {
					var c = cues[i];
					blocks[c.blockIndex] = c.headerLines.join("\n") + "\n" + formatCueOutput(c.orig, translated[i]);
				}
				return blocks.join("\n\n");
			},
		};
	}

	// ======================== Google Translate Batch Engine ========================

	function buildBatches(cues) {
		var batches = [];
		var cur = [];
		var curChars = 0;
		for (var i = 0; i < cues.length; i++) {
			var line = cues[i].orig;
			var nextChars = curChars + (cur.length ? 1 : 0) + line.length;
			if (cur.length > 0 && (cur.length >= MAX_BATCH_CUES || nextChars > MAX_BATCH_CHARS)) {
				batches.push(cur);
				cur = [];
				curChars = 0;
			}
			cur.push({ idx: i, text: line });
			curChars += (cur.length > 1 ? 1 : 0) + line.length;
		}
		if (cur.length > 0) batches.push(cur);
		return batches;
	}

	function parseTranslateResponse(raw, parserType) {
		var parsed = JSON.parse(raw);
		var full = "";
		if (parserType === "dict") {
			if (!Array.isArray(parsed) || parsed.length === 0) return null;
			if (Array.isArray(parsed[0]) && typeof parsed[0][0] === "string") {
				full = parsed[0][0];
			} else if (typeof parsed[0] === "string") {
				full = parsed[0];
			} else {
				return null;
			}
		} else if (parserType === "dj") {
			if (!parsed || !Array.isArray(parsed.sentences)) return null;
			for (var d = 0; d < parsed.sentences.length; d++) {
				if (parsed.sentences[d] && typeof parsed.sentences[d].trans === "string") {
					full += parsed.sentences[d].trans;
				}
			}
		} else if (parserType === "gtx") {
			if (!Array.isArray(parsed) || !Array.isArray(parsed[0])) return null;
			var segs = parsed[0];
			for (var s = 0; s < segs.length; s++) {
				if (segs[s] && typeof segs[s][0] === "string") {
					full += segs[s][0];
				}
			}
		} else {
			return null;
		}
		return full.split(/\r?\n/);
	}

	function translateBatch(batch, targetLang, startEpIdx, onEndpointWin, cb) {
		var lines = [];
		for (var i = 0; i < batch.length; i++) lines.push(batch[i].text);
		var encodedBody = "q=" + encodeURIComponent(lines.join("\n"));
		var tried = 0;
		var lastErr = null;

		function tryEndpoint(epIdx) {
			if (tried >= ENDPOINTS.length) {
				cb(false, null, lastErr || "all_failed", null);
				return;
			}
			var ep = ENDPOINTS[epIdx];
			tried++;

			var req = {
				url: ep.buildUrl(targetLang),
				headers: {
					"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
					"User-Agent": ep.ua,
					Accept: "*/*",
				},
				body: encodedBody,
			};

			var nextEp = function (errTag) {
				lastErr = ep.name + ":" + errTag;
				Logger.warn("Endpoint failed, trying next:", lastErr);
				tryEndpoint((epIdx + 1) % ENDPOINTS.length);
			};

			try {
				$httpClient.post(req, function (err, resp, data) {
					if (err) {
						nextEp("err:" + String(err && err.message ? err.message : err).slice(0, 30));
						return;
					}
					var status = resp && (resp.status || resp.statusCode);
					if (status && Number(status) !== 200) {
						nextEp("http:" + status);
						return;
					}
					var raw = typeof data === "string" && data ? data : (resp && resp.body);
					if (typeof raw !== "string" || !raw) {
						nextEp("empty");
						return;
					}
					try {
						var outLines = parseTranslateResponse(raw, ep.parser);
						if (!outLines) {
							nextEp("badjson");
							return;
						}
						if (onEndpointWin) onEndpointWin(epIdx, ep.name);
						cb(true, outLines, null, ep.name);
					} catch (_) {
						nextEp("parse");
					}
				});
			} catch (_) {
				nextEp("exc");
			}
		}

		tryEndpoint(startEpIdx);
	}

	function translateAll(cues, targetLang, doneCb) {
		var batches = buildBatches(cues);
		var results = new Array(cues.length);
		for (var r = 0; r < cues.length; r++) results[r] = cues[r].orig;

		var total = batches.length;
		var nextIdx = 0;
		var completed = 0;
		var okCount = 0;
		var firstErr = null;
		var active = 0;
		var preferredEpIdx = 0;
		var usedEndpoints = {};

		function launch() {
			while (active < MAX_CONCURRENCY && nextIdx < total) {
				(function (bIdx) {
					var batch = batches[bIdx];
					active++;
					translateBatch(
						batch,
						targetLang,
						preferredEpIdx,
						function (winIdx, winName) {
							preferredEpIdx = winIdx;
							usedEndpoints[winName] = true;
						},
						function (ok, outLines, errInfo) {
							active--;
							completed++;
							if (ok && outLines) {
								okCount++;
								for (var i = 0; i < batch.length; i++) {
									var tLine = i < outLines.length ? String(outLines[i] || "").trim() : "";
									results[batch[i].idx] = tLine || batch[i].text;
								}
							} else if (!firstErr && errInfo) {
								firstErr = errInfo;
							}
							if (completed >= total) {
								doneCb(results, okCount, total, firstErr, Object.keys(usedEndpoints).join(","));
							} else {
								launch();
							}
						}
					);
				})(nextIdx++);
			}
		}

		if (total === 0) {
			doneCb(results, 0, 0, null, "");
		} else {
			launch();
		}
	}

	// ======================== Main Handler ========================

	function main() {
		if (!Settings.AutoTranslate) {
			finish({});
			return;
		}
		if (
			typeof $request === "undefined" || !$request || !$request.url ||
			typeof $response === "undefined" || !$response ||
			typeof $response.body !== "string" || !$response.body
		) {
			finish({});
			return;
		}

		var query = parseQuery($request.url);
		var lang = query.lang || "";
		var kind = query.kind || "captions";
		var fmtParam = query.fmt || "";

		if (lang && isChinese(lang)) {
			Logger.debug("Already Chinese subtitle, skipping:", lang);
			finish({});
			return;
		}

		var contentType = getHeader($response.headers, "content-type");
		var format = detectFormat(contentType, fmtParam, $response.body);
		Logger.info("Translating format:", format, "lang:", lang, "kind:", kind);

		var parsed = null;
		if (format === "json3") parsed = parseJson3($response.body, kind);
		else if (format === "srv3") parsed = parseSrv3($response.body, kind);
		else if (format === "srv1") parsed = parseSrv1($response.body);
		else if (format === "vtt") parsed = parseVtt($response.body);

		if (!parsed || !parsed.cues || parsed.cues.length === 0) {
			Logger.debug("No translatable cues found, format:", format);
			notifyDebug("translate skip", "fmt=" + format + " cues=0");
			finish({});
			return;
		}

		var tl = mapGoogleTargetLang(Settings.TargetLang);
		var startTime = Date.now();
		translateAll(parsed.cues, tl, function (translated, okCount, totalBatches, firstErr, epUsed) {
			var elapsed = Date.now() - startTime;
			try {
				if (okCount === 0) {
					Logger.warn("All translate batches failed:", firstErr);
					notifyDebug(
						"translate FAIL",
						"fmt=" + format + " cues=" + parsed.cues.length + " 0/" + totalBatches + " " + (firstErr || "")
					);
					finish({});
					return;
				}
				var output = parsed.build(translated);
				var sample = String(translated[0] || "").slice(0, 24);
				Logger.info("Translated", parsed.cues.length, "cues via", epUsed, "in", elapsed + "ms");
				notifyDebug(
					"translate OK (" + format + ")",
					"ep=" + (epUsed || "-") + " cues=" + parsed.cues.length + " b=" + okCount + "/" + totalBatches + " " + elapsed + "ms " + sample
				);
				finish({ body: output });
			} catch (e) {
				Logger.error("Rebuild subtitle error:", e);
				notifyDebug("rebuild ERR", String(e && e.message ? e.message : e).slice(0, 60));
				finish({});
			}
		});
	}

	try {
		main();
	} catch (e) {
		Logger.error("Unhandled error:", e);
		finish({});
	}
})();
