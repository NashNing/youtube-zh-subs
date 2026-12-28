/**
 * YouTube 中文字幕 (Shadowrocket) - Bilingual Composite Script
 *
 * Pure ES/JSC script (zero Web-only globals: no URL, URLSearchParams,
 * TextEncoder, TextDecoder, fetch, crypto, or BigInt).
 *
 * Only runs when DualSub=true (triggered by subtype=Dual on /api/timedtext).
 * Fetches the original subtitle track (with tlang and subtype stripped to prevent
 * recursion) and merges it with the translated Chinese track.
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

	var LANG_CACHE_KEY = "@YTZhSubs.LangCache";
	var TOLERANCE_MS = 100;

	function stripQuotes(str) {
		if (str.length >= 2) {
			var first = str.charAt(0);
			var last = str.charAt(str.length - 1);
			if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
				return str.slice(1, -1);
			}
		}
		return str;
	}

	function parseArgs(raw) {
		var out = {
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
			if (key === "Position" && (val === "Forward" || val === "Reverse")) {
				out.Position = val;
			} else if (key === "LogLevel") {
				var lvl = val.toUpperCase();
				if (Object.prototype.hasOwnProperty.call(LOG_LEVELS, lvl)) out.LogLevel = lvl;
			}
		}
		return out;
	}

	var Settings = parseArgs(typeof $argument === "string" ? $argument : "");
	var currentLogLevel = LOG_LEVELS[Settings.LogLevel];
	if (typeof currentLogLevel !== "number") currentLogLevel = LOG_LEVELS.WARN;

	function logAt(level, prefix, args) {
		if (currentLogLevel < level) return;
		var parts = ["[YTZhSubs-Comp] " + prefix];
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

	// ======================== Safe $done ========================

	var finished = false;
	function finish(result) {
		if (finished) return;
		finished = true;
		$done(result || {});
	}

	// ======================== Pure-JS Raw-Preserving URL ========================

	function safeDecode(s) {
		try {
			return decodeURIComponent(s.replace(/\+/g, " "));
		} catch (_) {
			return s;
		}
	}

	function parseURL(urlStr) {
		var hashIdx = urlStr.indexOf("#");
		var hash = hashIdx >= 0 ? urlStr.slice(hashIdx) : "";
		var withoutHash = hashIdx >= 0 ? urlStr.slice(0, hashIdx) : urlStr;

		var qIdx = withoutHash.indexOf("?");
		var base = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
		var rawQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : "";

		var entries = [];
		if (rawQuery.length > 0) {
			var pairs = rawQuery.split("&");
			for (var i = 0; i < pairs.length; i++) {
				var p = pairs[i];
				if (!p) continue;
				var eq = p.indexOf("=");
				if (eq >= 0) {
					var rawKey = p.slice(0, eq);
					var rawVal = p.slice(eq + 1);
					entries.push({ rawKey: rawKey, key: safeDecode(rawKey), rawVal: rawVal, hasEq: true });
				} else {
					entries.push({ rawKey: p, key: safeDecode(p), rawVal: "", hasEq: false });
				}
			}
		}

		return {
			base: base,
			hash: hash,
			entries: entries,
			get: function (name) {
				for (var i = 0; i < this.entries.length; i++) {
					if (this.entries[i].key === name) return safeDecode(this.entries[i].rawVal);
				}
				return null;
			},
			set: function (name, value) {
				var encVal = encodeURIComponent(String(value));
				var found = false;
				for (var i = 0; i < this.entries.length; i++) {
					if (this.entries[i].key === name) {
						if (!found) {
							this.entries[i].rawVal = encVal;
							this.entries[i].hasEq = true;
							found = true;
						} else {
							this.entries.splice(i, 1);
							i--;
						}
					}
				}
				if (!found) {
					this.entries.push({
						rawKey: encodeURIComponent(name),
						key: name,
						rawVal: encVal,
						hasEq: true,
					});
				}
			},
			del: function (name) {
				for (var i = 0; i < this.entries.length; i++) {
					if (this.entries[i].key === name) {
						this.entries.splice(i, 1);
						i--;
					}
				}
			},
			toString: function () {
				var parts = [];
				for (var i = 0; i < this.entries.length; i++) {
					var e = this.entries[i];
					parts.push(e.hasEq ? e.rawKey + "=" + e.rawVal : e.rawKey);
				}
				return this.base + (parts.length ? "?" + parts.join("&") : "") + this.hash;
			},
		};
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

	function buildCleanHeaders(headers) {
		var out = {};
		if (!headers) return out;
		for (var k in headers) {
			if (!Object.prototype.hasOwnProperty.call(headers, k)) continue;
			var lk = k.toLowerCase();
			if (lk === "host" || lk === ":authority" || lk === "content-length" || lk === "accept-encoding") {
				continue;
			}
			out[k] = headers[k];
		}
		return out;
	}

	function getCachedLang(videoId) {
		if (!videoId) return null;
		try {
			var raw = $persistentStore.read(LANG_CACHE_KEY);
			if (!raw) return null;
			var arr = JSON.parse(raw);
			if (!Array.isArray(arr)) return null;
			for (var i = arr.length - 1; i >= 0; i--) {
				var item = arr[i];
				if (Array.isArray(item) && item[0] === videoId) return item[1];
			}
		} catch (_) {}
		return null;
	}

	// ======================== Text & XML Helpers ========================

	function combineTexts(transText, origText, position) {
		var t = String(transText || "").trim();
		var o = String(origText || "").trim();
		if (!o) return t;
		if (!t) return o;
		if (t === o) return t;
		return position === "Forward" ? o + "\n" + t : t + "\n" + o;
	}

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

	function getAttr(attrStr, name) {
		var re = new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i");
		var m = re.exec(attrStr);
		return m ? (m[1] !== undefined ? m[1] : m[2]) : null;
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

	// ======================== Two-Pointer Merge Helpers ========================

	function matchTwoPointer(transItems, origItems, getTime, onMatch) {
		var i = 0;
		var j = 0;
		var len1 = transItems.length;
		var len2 = origItems.length;
		while (i < len1 && j < len2) {
			var t1 = getTime(transItems[i]);
			var t2 = getTime(origItems[j]);
			if (Math.abs(t1 - t2) <= TOLERANCE_MS) {
				onMatch(transItems[i], origItems[j]);
			}
			var t1Next = i + 1 < len1 ? getTime(transItems[i + 1]) : t1;
			var t2Next = j + 1 < len2 ? getTime(origItems[j + 1]) : t2;
			if (Math.abs(t1Next - t2Next) <= TOLERANCE_MS) {
				i++;
				j++;
			} else if (t2 > t1) {
				i++;
			} else if (t1 > t2) {
				j++;
			} else {
				i++;
				j++;
			}
		}
	}

	// ======================== Format Mergers ========================

	function mergeJson3(transBody, origBody, kind, position) {
		var trans = JSON.parse(transBody);
		var orig = JSON.parse(origBody);
		if (!trans || !Array.isArray(trans.events) || !orig || !Array.isArray(orig.events)) {
			return null;
		}
		var isAsr = kind === "asr";

		var normalize = function (events) {
			var cues = [];
			for (var i = 0; i < events.length; i++) {
				var ev = events[i];
				if (!ev || !Array.isArray(ev.segs) || typeof ev.tStartMs !== "number") continue;
				if (isAsr) {
					var joined = "";
					for (var s = 0; s < ev.segs.length; s++) {
						joined += ev.segs[s] && ev.segs[s].utf8 ? ev.segs[s].utf8 : "";
					}
					ev.segs = [{ utf8: joined }];
					delete ev.wWinId;
				}
				var text = "";
				for (var k = 0; k < ev.segs.length; k++) {
					text += ev.segs[k] && ev.segs[k].utf8 ? ev.segs[k].utf8 : "";
				}
				if (!text.trim()) continue;
				cues.push({ ev: ev, t: ev.tStartMs, text: text });
			}
			return cues;
		};

		var tCues = normalize(trans.events);
		var oCues = normalize(orig.events);
		matchTwoPointer(
			tCues,
			oCues,
			function (c) { return c.t; },
			function (tc, oc) {
				tc.ev.segs = [{ utf8: combineTexts(tc.text, oc.text, position) }];
			}
		);
		return JSON.stringify(trans);
	}

	function parseSrv3Elements(xml) {
		var re = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
		var items = [];
		var m;
		while ((m = re.exec(xml)) !== null) {
			var attrs = m[1];
			var inner = m[2];
			var tStr = getAttr(attrs, "t");
			var t = tStr !== null ? parseInt(tStr, 10) : NaN;
			if (!isFinite(t)) continue;
			var text = decodeXmlEntities(stripTags(inner));
			items.push({
				start: m.index,
				end: m.index + m[0].length,
				attrs: attrs,
				t: t,
				text: text,
				merged: null,
			});
		}
		return items;
	}

	function mergeSrv3(transBody, origBody, kind, position) {
		var tXml = transBody;
		if (kind === "asr") {
			tXml = tXml.replace(/<wp\b([^>]*)>/gi, function (whole, attrs) {
				if (/\brc\s*=\s*(?:"[^"]*"|'[^']*')/i.test(attrs)) {
					return "<wp" + attrs.replace(/\brc\s*=\s*(?:"[^"]*"|'[^']*')/i, 'rc="1"') + ">";
				}
				return whole;
			});
		}
		var tItems = parseSrv3Elements(tXml);
		var oItems = parseSrv3Elements(origBody);
		if (!tItems.length || !oItems.length) return null;

		var tValid = [];
		for (var a = 0; a < tItems.length; a++) {
			if (tItems[a].text.trim()) tValid.push(tItems[a]);
		}
		var oValid = [];
		for (var b = 0; b < oItems.length; b++) {
			if (oItems[b].text.trim()) oValid.push(oItems[b]);
		}

		matchTwoPointer(
			tValid,
			oValid,
			function (c) { return c.t; },
			function (tc, oc) {
				tc.merged = combineTexts(tc.text, oc.text, position);
			}
		);

		var out = "";
		var cursor = 0;
		for (var i = 0; i < tItems.length; i++) {
			var it = tItems[i];
			out += tXml.slice(cursor, it.start);
			if (it.merged !== null) {
				out += "<p" + it.attrs + ">" + escapeXml(it.merged) + "</p>";
			} else if (kind === "asr") {
				out += "<p" + it.attrs + ">" + escapeXml(it.text) + "</p>";
			} else {
				out += tXml.slice(it.start, it.end);
			}
			cursor = it.end;
		}
		out += tXml.slice(cursor);
		return out;
	}

	function parseSrv1Elements(xml) {
		var re = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
		var items = [];
		var m;
		while ((m = re.exec(xml)) !== null) {
			var attrs = m[1];
			var inner = m[2];
			var sStr = getAttr(attrs, "start");
			var sec = sStr !== null ? parseFloat(sStr) : NaN;
			if (!isFinite(sec)) continue;
			items.push({
				start: m.index,
				end: m.index + m[0].length,
				attrs: attrs,
				t: Math.round(sec * 1000),
				text: decodeXmlEntities(stripTags(inner)),
				merged: null,
			});
		}
		return items;
	}

	function mergeSrv1(transBody, origBody, position) {
		var tItems = parseSrv1Elements(transBody);
		var oItems = parseSrv1Elements(origBody);
		if (!tItems.length || !oItems.length) return null;

		var tValid = [];
		for (var a = 0; a < tItems.length; a++) {
			if (tItems[a].text.trim()) tValid.push(tItems[a]);
		}
		var oValid = [];
		for (var b = 0; b < oItems.length; b++) {
			if (oItems[b].text.trim()) oValid.push(oItems[b]);
		}

		matchTwoPointer(
			tValid,
			oValid,
			function (c) { return c.t; },
			function (tc, oc) {
				tc.merged = combineTexts(tc.text, oc.text, position);
			}
		);

		var out = "";
		var cursor = 0;
		for (var i = 0; i < tItems.length; i++) {
			var it = tItems[i];
			out += transBody.slice(cursor, it.start);
			if (it.merged !== null) {
				out += "<text" + it.attrs + ">" + escapeXml(it.merged) + "</text>";
			} else {
				out += transBody.slice(it.start, it.end);
			}
			cursor = it.end;
		}
		out += transBody.slice(cursor);
		return out;
	}

	function parseVttTime(ts) {
		var m = /(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})/.exec(ts);
		if (!m) return NaN;
		var h = m[1] ? parseInt(m[1], 10) : 0;
		var min = parseInt(m[2], 10);
		var sec = parseInt(m[3], 10);
		var ms = parseInt(m[4], 10);
		return ((h * 60 + min) * 60 + sec) * 1000 + ms;
	}

	function parseVttCues(body) {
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
			var timeLine = lines[timeIdx];
			var t = parseVttTime(timeLine.split("-->")[0]);
			if (!isFinite(t)) continue;
			var textLines = lines.slice(timeIdx + 1);
			cues.push({
				blockIndex: i,
				headerLines: lines.slice(0, timeIdx + 1),
				t: t,
				text: textLines.join("\n"),
				merged: null,
			});
		}
		return { blocks: blocks, cues: cues };
	}

	function mergeVtt(transBody, origBody, position) {
		var tParsed = parseVttCues(transBody);
		var oParsed = parseVttCues(origBody);
		if (!tParsed.cues.length || !oParsed.cues.length) return null;

		var tValid = [];
		for (var a = 0; a < tParsed.cues.length; a++) {
			if (tParsed.cues[a].text.trim()) tValid.push(tParsed.cues[a]);
		}
		var oValid = [];
		for (var b = 0; b < oParsed.cues.length; b++) {
			if (oParsed.cues[b].text.trim()) oValid.push(oParsed.cues[b]);
		}

		matchTwoPointer(
			tValid,
			oValid,
			function (c) { return c.t; },
			function (tc, oc) {
				tc.merged = combineTexts(tc.text, oc.text, position);
			}
		);

		for (var i = 0; i < tParsed.cues.length; i++) {
			var c = tParsed.cues[i];
			if (c.merged !== null) {
				tParsed.blocks[c.blockIndex] = c.headerLines.join("\n") + "\n" + c.merged;
			}
		}
		return tParsed.blocks.join("\n\n");
	}

	// ======================== Main Handler ========================

	function main() {
		if (
			typeof $request === "undefined" || !$request || !$request.url ||
			typeof $response === "undefined" || !$response ||
			typeof $response.body !== "string" || !$response.body
		) {
			finish({});
			return;
		}

		var url = parseURL($request.url);
		var v = url.get("v");
		var tlang = url.get("tlang");
		var kind = url.get("kind") || "captions";
		var fmtParam = url.get("fmt");

		if (!tlang) {
			Logger.debug("No tlang parameter, skipping composite");
			finish({});
			return;
		}

		// Build original subtitle URL (MUST strip tlang and subtype to prevent recursion!)
		var origUrlObj = parseURL($request.url);
		var cachedLang = getCachedLang(v);
		if (cachedLang) {
			origUrlObj.set("lang", cachedLang);
		}
		origUrlObj.del("tlang");
		origUrlObj.del("subtype");
		var origUrl = origUrlObj.toString();
		Logger.info("Fetching original subtitle:", { v: v, lang: cachedLang || url.get("lang"), kind: kind });

		var req = {
			url: origUrl,
			headers: buildCleanHeaders($request.headers),
		};

		$httpClient.get(req, function (err, resp, data) {
			try {
				if (err) {
					Logger.warn("Failed to fetch original subtitle:", err);
					finish({});
					return;
				}
				var origBody = typeof data === "string" && data ? data : (resp && resp.body);
				var status = resp && (resp.status || resp.statusCode);
				if ((status && status >= 400) || typeof origBody !== "string" || !origBody) {
					Logger.warn("Original subtitle unavailable, status:", status);
					finish({});
					return;
				}

				var contentType = getHeader($response.headers, "content-type");
				var format = detectFormat(contentType, fmtParam, $response.body);
				Logger.info("Merging subtitle format:", format, "position:", Settings.Position);

				var merged = null;
				if (format === "json3") {
					merged = mergeJson3($response.body, origBody, kind, Settings.Position);
				} else if (format === "srv3") {
					merged = mergeSrv3($response.body, origBody, kind, Settings.Position);
				} else if (format === "srv1") {
					merged = mergeSrv1($response.body, origBody, Settings.Position);
				} else if (format === "vtt") {
					merged = mergeVtt($response.body, origBody, Settings.Position);
				} else {
					Logger.warn("Unsupported subtitle format:", format);
				}

				if (merged) {
					finish({ body: merged });
				} else {
					finish({});
				}
			} catch (e) {
				Logger.error("Composite failed:", e);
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
