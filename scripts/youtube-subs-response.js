/**
 * YouTube 中文字幕 (Shadowrocket) - Response Script
 *
 * Pure ES/JSC script (zero Web-only globals: no URL, URLSearchParams,
 * TextEncoder, TextDecoder, fetch, crypto, or BigInt).
 *
 * Handles:
 *  - POST /youtubei/v1/player (JSON on www/m.youtube.com, Protobuf on youtubei.googleapis.com)
 *  - POST /youtubei/v1/get_watch (Protobuf on youtubei.googleapis.com)
 *
 * Unlocks translation on all caption tracks (isTranslatable=true), enables audioTrack
 * captions visibility, puts Simplified/Traditional Chinese at the top of translationLanguages,
 * and sets defaultCaptionTrackIndex=0 when absent.
 */
(function () {
	"use strict";

	// ======================== Config & Logging ========================

	var DEFAULTS = {
		AutoCC: true,
		LogLevel: "WARN",
	};

	var LOG_LEVELS = {
		OFF: 0,
		ERROR: 1,
		WARN: 2,
		INFO: 3,
		DEBUG: 4,
	};

	var TRANSLATION_LANGS = [
		{ code: "zh-Hans", name: "中文（简体）" },
		{ code: "zh-Hant", name: "中文（繁体）" },
		{ code: "en", name: "English - 英语" },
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
			AutoCC: DEFAULTS.AutoCC,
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
			if (key === "AutoCC") out.AutoCC = parseBool(val, DEFAULTS.AutoCC);
			else if (key === "LogLevel") {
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
		var parts = ["[YTZhSubs-Res] " + prefix];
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

	function parseURLBasics(urlStr) {
		var hashIdx = urlStr.indexOf("#");
		var withoutHash = hashIdx >= 0 ? urlStr.slice(0, hashIdx) : urlStr;
		var qIdx = withoutHash.indexOf("?");
		var base = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
		var schemeIdx = base.indexOf("://");
		var afterScheme = schemeIdx >= 0 ? base.slice(schemeIdx + 3) : base;
		var pathIdx = afterScheme.indexOf("/");
		var hostPort = pathIdx >= 0 ? afterScheme.slice(0, pathIdx) : afterScheme;
		var pathname = pathIdx >= 0 ? afterScheme.slice(pathIdx) : "/";
		var colonIdx = hostPort.indexOf(":");
		var hostname = (colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort).toLowerCase();
		return { hostname: hostname, pathname: pathname };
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

	// ======================== Pure-JS UTF-8 Encoder ========================

	function utf8Encode(str) {
		var bytes = [];
		for (var i = 0; i < str.length; i++) {
			var code = str.charCodeAt(i);
			if (code < 0x80) {
				bytes.push(code);
			} else if (code < 0x800) {
				bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
			} else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
				var next = str.charCodeAt(i + 1);
				if (next >= 0xdc00 && next <= 0xdfff) {
					var cp = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
					bytes.push(
						0xf0 | (cp >> 18),
						0x80 | ((cp >> 12) & 0x3f),
						0x80 | ((cp >> 6) & 0x3f),
						0x80 | (cp & 0x3f)
					);
					i++;
				} else {
					bytes.push(0xef, 0xbf, 0xbd);
				}
			} else if (code >= 0xd800 && code <= 0xdfff) {
				bytes.push(0xef, 0xbf, 0xbd);
			} else {
				bytes.push(
					0xe0 | (code >> 12),
					0x80 | ((code >> 6) & 0x3f),
					0x80 | (code & 0x3f)
				);
			}
		}
		return new Uint8Array(bytes);
	}

	// ======================== Minimal Protobuf Wire Codec ========================

	function toUint8Array(data) {
		if (!data) return null;
		if (data instanceof Uint8Array) return data;
		if (data instanceof ArrayBuffer) return new Uint8Array(data);
		if (ArrayBuffer.isView(data)) {
			return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
		}
		return null;
	}

	function readVarint(buf, pos) {
		var value = 0;
		var mul = 1;
		var len = buf.length;
		for (var i = 0; i < 10; i++) {
			if (pos >= len) throw new Error("Truncated varint");
			var b = buf[pos++];
			value += (b & 0x7f) * mul;
			if (b < 0x80) return { value: value, pos: pos };
			mul *= 128;
		}
		throw new Error("Varint too long");
	}

	function skipVarint(buf, pos) {
		var len = buf.length;
		for (var i = 0; i < 10; i++) {
			if (pos >= len) throw new Error("Truncated varint");
			if (buf[pos++] < 0x80) return pos;
		}
		throw new Error("Varint too long");
	}

	function writeVarint(n, out) {
		while (n >= 0x80) {
			out.push((n % 128) | 0x80);
			n = Math.floor(n / 128);
		}
		out.push(n);
	}

	function encodeVarintField(fieldNo, value) {
		var out = [];
		writeVarint(fieldNo * 8 + 0, out);
		writeVarint(value, out);
		return new Uint8Array(out);
	}

	function encodeLenField(fieldNo, bytes) {
		var header = [];
		writeVarint(fieldNo * 8 + 2, header);
		writeVarint(bytes.length, header);
		return concatBytes([new Uint8Array(header), bytes]);
	}

	function encodeStringField(fieldNo, str) {
		return encodeLenField(fieldNo, utf8Encode(str));
	}

	function concatBytes(chunks) {
		var total = 0;
		for (var i = 0; i < chunks.length; i++) total += chunks[i].length;
		var out = new Uint8Array(total);
		var offset = 0;
		for (var j = 0; j < chunks.length; j++) {
			out.set(chunks[j], offset);
			offset += chunks[j].length;
		}
		return out;
	}

	function parseFields(buf) {
		var fields = [];
		var pos = 0;
		var len = buf.length;
		while (pos < len) {
			var start = pos;
			var tagRes = readVarint(buf, pos);
			var tag = tagRes.value;
			pos = tagRes.pos;
			var fieldNo = Math.floor(tag / 8);
			var wireType = tag % 8;
			if (fieldNo <= 0) throw new Error("Invalid field number: " + fieldNo);
			var dataStart = pos;
			var dataEnd = pos;
			if (wireType === 0) {
				pos = skipVarint(buf, pos);
				dataEnd = pos;
			} else if (wireType === 1) {
				pos += 8;
				if (pos > len) throw new Error("Truncated 64-bit field");
				dataEnd = pos;
			} else if (wireType === 2) {
				var lenRes = readVarint(buf, pos);
				pos = lenRes.pos;
				dataStart = pos;
				pos += lenRes.value;
				if (pos > len) throw new Error("Truncated length-delimited field");
				dataEnd = pos;
			} else if (wireType === 3) {
				var depth = 1;
				while (depth > 0) {
					if (pos >= len) throw new Error("Unterminated group");
					var gTag = readVarint(buf, pos);
					pos = gTag.pos;
					var gWire = gTag.value % 8;
					if (gWire === 0) pos = skipVarint(buf, pos);
					else if (gWire === 1) pos += 8;
					else if (gWire === 2) {
						var gl = readVarint(buf, pos);
						pos = gl.pos + gl.value;
					} else if (gWire === 3) depth++;
					else if (gWire === 4) depth--;
					else if (gWire === 5) pos += 4;
					else throw new Error("Invalid wire type inside group: " + gWire);
					if (pos > len) throw new Error("Truncated group");
				}
				dataEnd = pos;
			} else if (wireType === 5) {
				pos += 4;
				if (pos > len) throw new Error("Truncated 32-bit field");
				dataEnd = pos;
			} else {
				throw new Error("Unsupported wire type: " + wireType);
			}
			fields.push({
				fieldNo: fieldNo,
				wireType: wireType,
				raw: buf.subarray(start, pos),
				dataStart: dataStart,
				dataEnd: dataEnd,
			});
		}
		return fields;
	}

	// ======================== Translation Language Builders ========================

	function buildTranslationLanguagesJSON(isDesktop) {
		var list = [];
		for (var i = 0; i < TRANSLATION_LANGS.length; i++) {
			var item = TRANSLATION_LANGS[i];
			list.push({
				languageCode: item.code,
				languageName: isDesktop
					? { simpleText: item.name }
					: { runs: [{ text: item.name }] },
			});
		}
		return list;
	}

	function encodeTranslationLanguageProto(code, text) {
		// TranslationLanguage { 1: languageCode, 2: Name { 1: Runs { 1: text } } }
		var runs = encodeStringField(1, text);
		var name = encodeLenField(1, runs);
		return concatBytes([
			encodeStringField(1, code),
			encodeLenField(2, name),
		]);
	}

	// ======================== JSON Patcher ========================

	function patchCaptionsJSON(body, hostname) {
		var renderer = body && body.captions && body.captions.playerCaptionsTracklistRenderer;
		if (!renderer) return false;
		if (!Array.isArray(renderer.captionTracks) || renderer.captionTracks.length === 0) {
			return false;
		}
		for (var i = 0; i < renderer.captionTracks.length; i++) {
			renderer.captionTracks[i].isTranslatable = true;
		}
		if (Array.isArray(renderer.audioTracks)) {
			for (var j = 0; j < renderer.audioTracks.length; j++) {
				var audio = renderer.audioTracks[j];
				audio.visibility = 2;
				audio.hasDefaultTrack = true;
				if (Settings.AutoCC) {
					audio.captionsInitialState = 3;
				}
			}
		}
		var isDesktop = hostname !== "m.youtube.com";
		renderer.translationLanguages = buildTranslationLanguagesJSON(isDesktop);
		if (
			renderer.defaultCaptionTrackIndex === undefined ||
			renderer.defaultCaptionTrackIndex === null
		) {
			renderer.defaultCaptionTrackIndex = 0;
		}
		return true;
	}

	// ======================== Protobuf Surgical Patchers ========================

	var RENDERER_FIELD_NO = 51621377;

	function patchCaptionTrack(buf) {
		var fields = parseFields(buf);
		var chunks = [];
		for (var i = 0; i < fields.length; i++) {
			var f = fields[i];
			if (f.fieldNo === 7 && f.wireType === 0) continue; // isTranslatable
			chunks.push(f.raw);
		}
		chunks.push(encodeVarintField(7, 1));
		return concatBytes(chunks);
	}

	function patchAudioTrack(buf) {
		var fields = parseFields(buf);
		var chunks = [];
		for (var i = 0; i < fields.length; i++) {
			var f = fields[i];
			if (f.wireType === 0 && (f.fieldNo === 5 || f.fieldNo === 6)) continue;
			if (Settings.AutoCC && f.wireType === 0 && f.fieldNo === 11) continue;
			chunks.push(f.raw);
		}
		chunks.push(encodeVarintField(5, 2)); // visibility = ON
		chunks.push(encodeVarintField(6, 1)); // hasDefaultTrack = true
		if (Settings.AutoCC) {
			chunks.push(encodeVarintField(11, 3)); // captionsInitialState = ON_RECOMMENDED
		}
		return concatBytes(chunks);
	}

	function patchRenderer(buf) {
		var fields = parseFields(buf);
		var captionTrackCount = 0;
		for (var c = 0; c < fields.length; c++) {
			if (fields[c].fieldNo === 1 && fields[c].wireType === 2) {
				captionTrackCount++;
			}
		}
		if (captionTrackCount === 0) return null;

		var chunks = [];
		var hasDefaultCaptionTrackIndex = false;

		for (var i = 0; i < fields.length; i++) {
			var f = fields[i];
			if (f.fieldNo === 1 && f.wireType === 2) {
				var ct = buf.subarray(f.dataStart, f.dataEnd);
				chunks.push(encodeLenField(1, patchCaptionTrack(ct)));
			} else if (f.fieldNo === 2 && f.wireType === 2) {
				var at = buf.subarray(f.dataStart, f.dataEnd);
				chunks.push(encodeLenField(2, patchAudioTrack(at)));
			} else if (f.fieldNo === 3 && f.wireType === 2) {
				// Replace existing translationLanguages
				continue;
			} else {
				if (f.fieldNo === 6 && f.wireType === 0) {
					hasDefaultCaptionTrackIndex = true;
				}
				chunks.push(f.raw);
			}
		}

		for (var t = 0; t < TRANSLATION_LANGS.length; t++) {
			var lang = TRANSLATION_LANGS[t];
			chunks.push(encodeLenField(3, encodeTranslationLanguageProto(lang.code, lang.name)));
		}

		if (!hasDefaultCaptionTrackIndex) {
			chunks.push(encodeVarintField(6, 0));
		}

		return concatBytes(chunks);
	}

	function patchCaptions(buf) {
		var fields = parseFields(buf);
		var chunks = [];
		var patched = false;
		for (var i = 0; i < fields.length; i++) {
			var f = fields[i];
			if (f.fieldNo === RENDERER_FIELD_NO && f.wireType === 2) {
				var rendererBuf = buf.subarray(f.dataStart, f.dataEnd);
				var newRenderer = patchRenderer(rendererBuf);
				if (newRenderer) {
					chunks.push(encodeLenField(RENDERER_FIELD_NO, newRenderer));
					patched = true;
					continue;
				}
			}
			chunks.push(f.raw);
		}
		return patched ? concatBytes(chunks) : null;
	}

	function patchPlayerResponse(buf) {
		var fields = parseFields(buf);
		var chunks = [];
		var patched = false;
		for (var i = 0; i < fields.length; i++) {
			var f = fields[i];
			if (f.fieldNo === 10 && f.wireType === 2) {
				var capBuf = buf.subarray(f.dataStart, f.dataEnd);
				var newCap = patchCaptions(capBuf);
				if (newCap) {
					chunks.push(encodeLenField(10, newCap));
					patched = true;
					continue;
				}
			}
			chunks.push(f.raw);
		}
		return patched ? concatBytes(chunks) : null;
	}

	function patchGetWatchEntry(buf) {
		var fields = parseFields(buf);
		var chunks = [];
		var patched = false;
		for (var i = 0; i < fields.length; i++) {
			var f = fields[i];
			if (f.fieldNo === 2 && f.wireType === 2) {
				var prBuf = buf.subarray(f.dataStart, f.dataEnd);
				var newPr = patchPlayerResponse(prBuf);
				if (newPr) {
					chunks.push(encodeLenField(2, newPr));
					patched = true;
					continue;
				}
			}
			chunks.push(f.raw);
		}
		return patched ? concatBytes(chunks) : null;
	}

	function patchGetWatchResponse(buf) {
		var fields = parseFields(buf);
		var chunks = [];
		var patched = false;
		for (var i = 0; i < fields.length; i++) {
			var f = fields[i];
			if (f.fieldNo === 1 && f.wireType === 2) {
				var entryBuf = buf.subarray(f.dataStart, f.dataEnd);
				var newEntry = patchGetWatchEntry(entryBuf);
				if (newEntry) {
					chunks.push(encodeLenField(1, newEntry));
					patched = true;
					continue;
				}
			}
			chunks.push(f.raw);
		}
		return patched ? concatBytes(chunks) : null;
	}

	// ======================== Main Handler ========================

	function main() {
		if (
			typeof $request === "undefined" || !$request || !$request.url ||
			typeof $response === "undefined" || !$response
		) {
			finish({});
			return;
		}

		var url = parseURLBasics($request.url);
		var contentType = String(getHeader($response.headers, "content-type") || "")
			.split(";")[0]
			.trim()
			.toLowerCase();
		Logger.debug(url.hostname + url.pathname, contentType);

		// 0. Diagnostic-only timedtext response inspector (active only in DEBUG mode)
		if (url.pathname === "/api/timedtext") {
			if (Settings.LogLevel === "DEBUG") {
				var st = $response.status || $response.statusCode || "?";
				var rawBody = $response.body;
				var len = 0;
				var preview = "";
				if (typeof rawBody === "string") {
					len = rawBody.length;
					preview = rawBody.replace(/[\r\n\t]+/g, " ").replace(/[^\x20-\x7E\u4e00-\u9fff]/g, "").slice(0, 60);
				} else if (rawBody && typeof rawBody.byteLength === "number") {
					len = rawBody.byteLength;
					preview = "[binary]";
				}
				notifyDebug(
					"timedtext resp",
					"status=" + st + " len=" + len + " ct=" + (contentType || "-") + (preview ? " " + preview : "")
				);
			}
			finish({});
			return;
		}

		// 1. JSON response (/youtubei/v1/player)
		if (contentType === "application/json" || contentType === "text/json") {
			if (url.pathname !== "/youtubei/v1/player" || typeof $response.body !== "string" || !$response.body) {
				finish({});
				return;
			}
			var json = JSON.parse($response.body);
			if (patchCaptionsJSON(json, url.hostname)) {
				Logger.info("Patched JSON player response captions");
				notifyDebug("captions patched", url.pathname + " " + contentType);
				finish({ body: JSON.stringify(json) });
				return;
			}
			Logger.debug("No captions to patch in JSON response");
			finish({});
			return;
		}

		// 2. Protobuf response (/youtubei/v1/player or /youtubei/v1/get_watch)
		var isProtoCT =
			contentType === "application/protobuf" ||
			contentType === "application/x-protobuf" ||
			contentType === "application/vnd.google.protobuf" ||
			contentType === "application/octet-stream";

		if (
			isProtoCT &&
			(url.pathname === "/youtubei/v1/player" || url.pathname === "/youtubei/v1/get_watch")
		) {
			var raw = toUint8Array($response.body) || toUint8Array($response.bodyBytes);
			if (!raw || raw.length === 0) {
				finish({});
				return;
			}
			var patched =
				url.pathname === "/youtubei/v1/get_watch"
					? patchGetWatchResponse(raw)
					: patchPlayerResponse(raw);
			if (patched) {
				Logger.info("Patched Protobuf captions for", url.pathname);
				notifyDebug("captions patched", url.pathname + " " + contentType);
				finish({ body: patched });
				return;
			}
			Logger.debug("No captions to patch in Protobuf response");
			finish({});
			return;
		}

		finish({});
	}

	try {
		main();
	} catch (e) {
		Logger.error("Unhandled error:", e);
		finish({});
	}
})();
