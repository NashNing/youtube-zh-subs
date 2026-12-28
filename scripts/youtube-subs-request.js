/**
 * YouTube 中文字幕 (Shadowrocket) - Request Script (v2.0.0)
 *
 * Pure ES/JSC script (zero Web-only globals: no URL, URLSearchParams,
 * TextEncoder, TextDecoder, fetch, crypto, or BigInt).
 *
 * Handles:
 *  1. POST /youtubei/v1/player (JSON & Protobuf) -> enables auto captions when AutoCC=true
 *  2. GET  /api/timedtext -> strips tlang if manually selected so YouTube always returns
 *     clean original subtitles for youtube-subs-translate.js to translate via Google Translate.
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
		var parts = ["[YTZhSubs-Req] " + prefix];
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

		var schemeIdx = base.indexOf("://");
		var afterScheme = schemeIdx >= 0 ? base.slice(schemeIdx + 3) : base;
		var pathIdx = afterScheme.indexOf("/");
		var hostPort = pathIdx >= 0 ? afterScheme.slice(0, pathIdx) : afterScheme;
		var pathname = pathIdx >= 0 ? afterScheme.slice(pathIdx) : "/";
		var colonIdx = hostPort.indexOf(":");
		var hostname = (colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort).toLowerCase();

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
			hostname: hostname,
			pathname: pathname,
			hash: hash,
			entries: entries,
			changed: false,
			get: function (name) {
				for (var i = 0; i < this.entries.length; i++) {
					if (this.entries[i].key === name) return safeDecode(this.entries[i].rawVal);
				}
				return null;
			},
			del: function (name) {
				for (var i = 0; i < this.entries.length; i++) {
					if (this.entries[i].key === name) {
						this.entries.splice(i, 1);
						i--;
						this.changed = true;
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

	// ======================== Minimal Protobuf Wire Patcher ========================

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

	function patchContentPlaybackContext(buf) {
		var fields = parseFields(buf);
		var targetFields = { 4: true, 6: true, 8: true, 9: true };
		var chunks = [];
		for (var i = 0; i < fields.length; i++) {
			var f = fields[i];
			if (targetFields[f.fieldNo] && f.wireType === 0) continue;
			chunks.push(f.raw);
		}
		chunks.push(encodeVarintField(4, 1));
		chunks.push(encodeVarintField(6, 1));
		chunks.push(encodeVarintField(8, 1));
		chunks.push(encodeVarintField(9, 1));
		return concatBytes(chunks);
	}

	function patchPlaybackContext(buf) {
		var fields = parseFields(buf);
		var chunks = [];
		var patched = false;
		for (var i = 0; i < fields.length; i++) {
			var f = fields[i];
			if (f.fieldNo === 1 && f.wireType === 2) {
				var inner = buf.subarray(f.dataStart, f.dataEnd);
				chunks.push(encodeLenField(1, patchContentPlaybackContext(inner)));
				patched = true;
			} else {
				chunks.push(f.raw);
			}
		}
		return patched ? concatBytes(chunks) : null;
	}

	function patchPlayerRequestProto(rawBuf) {
		var fields = parseFields(rawBuf);
		var chunks = [];
		var patched = false;
		for (var i = 0; i < fields.length; i++) {
			var f = fields[i];
			if (f.fieldNo === 4 && f.wireType === 2) {
				var inner = rawBuf.subarray(f.dataStart, f.dataEnd);
				var newInner = patchPlaybackContext(inner);
				if (newInner) {
					chunks.push(encodeLenField(4, newInner));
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
		if (typeof $request === "undefined" || !$request || !$request.url) {
			finish({});
			return;
		}

		var url = parseURL($request.url);
		var method = String($request.method || "GET").toUpperCase();
		Logger.debug(method, url.hostname + url.pathname);

		// 1. POST /youtubei/v1/player -> enable auto captions
		if (method === "POST" && url.pathname === "/youtubei/v1/player") {
			if (!Settings.AutoCC) {
				finish({});
				return;
			}
			var contentType = String(getHeader($request.headers, "content-type") || "")
				.split(";")[0]
				.trim()
				.toLowerCase();
			if (contentType === "application/json" || contentType === "text/json") {
				if (typeof $request.body !== "string" || !$request.body) {
					finish({});
					return;
				}
				var body = JSON.parse($request.body);
				if (body && body.playbackContext && body.playbackContext.contentPlaybackContext) {
					body.playbackContext.contentPlaybackContext.autoCaptionsDefaultOn = true;
					Logger.info("Enabled autoCaptionsDefaultOn in JSON player request");
					finish({ body: JSON.stringify(body) });
					return;
				}
				finish({});
				return;
			}
			if (
				contentType === "application/protobuf" ||
				contentType === "application/x-protobuf" ||
				contentType === "application/vnd.google.protobuf"
			) {
				var raw = toUint8Array($request.body) || toUint8Array($request.bodyBytes);
				if (!raw || raw.length === 0) {
					finish({});
					return;
				}
				var patched = patchPlayerRequestProto(raw);
				if (patched) {
					Logger.info("Patched Protobuf player request (AutoCC)");
					finish({ body: patched });
					return;
				}
				finish({});
				return;
			}
			finish({});
			return;
		}

		// 2. GET /api/timedtext -> strip tlang if user manually selected Auto-translate
		if (
			method === "GET" &&
			(url.hostname === "www.youtube.com" || url.hostname === "m.youtube.com") &&
			url.pathname === "/api/timedtext"
		) {
			if (url.get("tlang") !== null) {
				url.del("tlang");
				Logger.info("Stripped tlang for client-side translation");
				finish({ url: url.toString(), headers: $request.headers });
				return;
			}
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
