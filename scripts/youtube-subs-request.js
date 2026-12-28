/**
 * YouTube 中文字幕 (Shadowrocket) - Request Script
 *
 * Pure ES/JSC script (zero Web-only globals: no URL, URLSearchParams,
 * TextEncoder, TextDecoder, fetch, crypto, or BigInt).
 *
 * Handles:
 *  1. POST /youtubei/v1/player (JSON & Protobuf) -> enables auto captions when AutoCC=true
 *  2. GET  /api/timedtext -> caches video source lang, injects tlang=zh-Hans,
 *     optional subtype=Dual, and desktop Chrome Cookie/User-Agent headers for App requests.
 */
(function () {
	"use strict";

	// ======================== Config & Logging ========================

	var DEFAULTS = {
		TargetLang: "zh-Hans",
		AutoTranslate: true,
		AutoCC: true,
		DualSub: false,
		Position: "Reverse",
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
	var LANG_CACHE_MAX = 20;
	var COOKIE_CACHE_KEY = "@YTZhSubs.BrowserCookies.v2";
	var COOKIE_EXPIRES_KEY = "@YTZhSubs.BrowserCookiesExpires.v2";
	var BROWSER_UA =
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
	var CORE_COOKIES = [
		"YSC",
		"VISITOR_INFO1_LIVE",
		"VISITOR_PRIVACY_METADATA",
		"__Secure-ROLLOUT_TOKEN",
	];
	var ACCEPTED_COOKIES = CORE_COOKIES;
	var DEFAULT_COOKIE_TTL_MS = 6 * 3600 * 1000;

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
			AutoCC: DEFAULTS.AutoCC,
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
			// Ignore unsubstituted Shadowrocket {{{...}}} placeholders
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
				case "AutoCC":
					out.AutoCC = parseBool(val, DEFAULTS.AutoCC);
					break;
				case "DualSub":
					out.DualSub = parseBool(val, DEFAULTS.DualSub);
					break;
				case "Position":
					if (val === "Forward" || val === "Reverse") out.Position = val;
					break;
				case "LogLevel": {
					var lvl = val.toUpperCase();
					if (Object.prototype.hasOwnProperty.call(LOG_LEVELS, lvl)) {
						out.LogLevel = lvl;
					}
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

	function notifyDebug(subtitle, body) {
		if (Settings.LogLevel !== "DEBUG") return;
		try {
			if (typeof $notification !== "undefined" && $notification && typeof $notification.post === "function") {
				$notification.post("YTZhSubs DEBUG", String(subtitle || ""), String(body || ""));
			}
		} catch (_) {}
	}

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
					if (this.entries[i].key === name) {
						return safeDecode(this.entries[i].rawVal);
					}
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
				this.changed = true;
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

	// ======================== Header & Lang Helpers ========================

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

	function sameBaseLang(a, b) {
		var ba = String(a || "").split(/[-_]/)[0].toLowerCase();
		var bb = String(b || "").split(/[-_]/)[0].toLowerCase();
		return Boolean(ba) && ba === bb;
	}

	function saveLangCache(videoId, lang) {
		if (!videoId || !lang) return;
		var arr = [];
		try {
			var raw = $persistentStore.read(LANG_CACHE_KEY);
			if (raw) {
				var parsed = JSON.parse(raw);
				if (Array.isArray(parsed)) arr = parsed;
			}
		} catch (_) {}
		var next = [];
		for (var i = 0; i < arr.length; i++) {
			var item = arr[i];
			if (Array.isArray(item) && item.length === 2 && item[0] !== videoId) {
				next.push(item);
			}
		}
		next.push([videoId, lang]);
		if (next.length > LANG_CACHE_MAX) {
			next = next.slice(next.length - LANG_CACHE_MAX);
		}
		try {
			$persistentStore.write(JSON.stringify(next), LANG_CACHE_KEY);
		} catch (e) {
			Logger.warn("Failed to write lang cache:", e);
		}
	}

	// ======================== BrowserHeaders (sw.js Cookie) ========================

	function collectSetCookieHeader(headers) {
		if (!headers) return "";
		var parts = [];
		for (var k in headers) {
			if (!Object.prototype.hasOwnProperty.call(headers, k)) continue;
			if (k.toLowerCase() !== "set-cookie") continue;
			var val = headers[k];
			if (Array.isArray(val)) {
				for (var i = 0; i < val.length; i++) {
					if (val[i]) parts.push(String(val[i]));
				}
			} else if (val) {
				parts.push(String(val));
			}
		}
		return parts.join(", ");
	}

	function parseCookieHeader(headers) {
		var combined = collectSetCookieHeader(headers);
		if (!combined) return { cookie: null, foundCount: 0, coreCount: 0, hasSetCookie: false };
		// Split on comma only when followed by another cookie name=value pair
		var entries = combined.split(/,(?=\s*[^=;,\s]+=)/);
		var found = {};
		var foundCount = 0;
		var coreCount = 0;
		var minExpires = Infinity;

		for (var i = 0; i < entries.length; i++) {
			var entry = entries[i].trim();
			if (!entry) continue;
			var segments = entry.split(";");
			var pair = segments[0].trim();
			var eq = pair.indexOf("=");
			if (eq <= 0) continue;
			var name = pair.slice(0, eq).trim();
			var val = pair.slice(eq + 1);
			if (!val) continue;
			var isAccepted = false;
			for (var r = 0; r < ACCEPTED_COOKIES.length; r++) {
				if (ACCEPTED_COOKIES[r] === name) {
					isAccepted = true;
					break;
				}
			}
			if (!isAccepted) continue;
			if (!Object.prototype.hasOwnProperty.call(found, name)) {
				foundCount++;
				for (var c = 0; c < CORE_COOKIES.length; c++) {
					if (CORE_COOKIES[c] === name) {
						coreCount++;
						break;
					}
				}
			}
			found[name] = name + "=" + val;

			for (var s = 1; s < segments.length; s++) {
				var attr = segments[s].trim();
				if (attr.toLowerCase().indexOf("expires=") === 0) {
					var ts = Date.parse(attr.slice(8).trim());
					if (isFinite(ts) && ts < minExpires) {
						minExpires = ts;
					}
				}
			}
		}

		if (coreCount < CORE_COOKIES.length) {
			Logger.warn("sw.js returned incomplete core cookies:", coreCount + "/" + CORE_COOKIES.length);
			return { cookie: null, foundCount: foundCount, coreCount: coreCount, hasSetCookie: true };
		}

		var cookiePairs = [];
		for (var j = 0; j < ACCEPTED_COOKIES.length; j++) {
			var cname = ACCEPTED_COOKIES[j];
			if (Object.prototype.hasOwnProperty.call(found, cname)) {
				cookiePairs.push(found[cname]);
			}
		}

		var expires =
			isFinite(minExpires) && minExpires > Date.now()
				? minExpires
				: Date.now() + DEFAULT_COOKIE_TTL_MS;

		return {
			cookie: cookiePairs.join("; "),
			expires: expires,
			foundCount: foundCount,
			coreCount: coreCount,
			hasSetCookie: true,
		};
	}

	function fetchSwJsCookies(cb) {
		var req = {
			url: "https://www.youtube.com/sw.js",
			headers: {
				"User-Agent": BROWSER_UA,
				Referer: "https://www.youtube.com/",
				Accept: "*/*",
				"Accept-Language": "en-US, en;q=0.9",
			},
			"auto-redirect": true,
			"auto-cookie": false,
		};
		try {
			$httpClient.get(req, function (err, resp) {
				if (err) {
					Logger.warn("Failed to fetch sw.js:", err);
					cb(null, "err:" + String(err && err.message ? err.message : err).slice(0, 60));
					return;
				}
				var status = resp && (resp.status || resp.statusCode);
				if (Number(status) !== 200) {
					Logger.warn("sw.js HTTP status:", status);
					cb(null, "http:" + status);
					return;
				}
				var parsed = parseCookieHeader(resp.headers);
				if (parsed && parsed.cookie) {
					try {
						$persistentStore.write(parsed.cookie, COOKIE_CACHE_KEY);
						$persistentStore.write(String(parsed.expires), COOKIE_EXPIRES_KEY);
					} catch (e) {
						Logger.warn("Failed to cache cookies:", e);
					}
					cb(parsed.cookie, "ok:" + parsed.foundCount);
				} else if (parsed && !parsed.hasSetCookie) {
					cb(null, "nocookie");
				} else {
					cb(null, "few:" + (parsed ? parsed.foundCount : 0));
				}
			});
		} catch (e) {
			Logger.warn("Exception fetching sw.js:", e);
			cb(null, "err:" + String(e && e.message ? e.message : e).slice(0, 60));
		}
	}

	function ensureBrowserHeaders(origHeaders, cb) {
		var hasLowerUA = origHeaders && Object.prototype.hasOwnProperty.call(origHeaders, "user-agent");
		var hasUpperUA = origHeaders && Object.prototype.hasOwnProperty.call(origHeaders, "User-Agent");
		var uaKey = hasLowerUA && !hasUpperUA ? "user-agent" : "User-Agent";
		var cookieKey = uaKey === "user-agent" ? "cookie" : "Cookie";

		// Safari / Web already has Cookie header; keep it untouched
		if (getHeader(origHeaders, "cookie")) {
			Logger.debug("Existing Cookie header preserved");
			cb(null, false, { origCookie: "yes", sw: "skip", uaKey: uaKey });
			return;
		}

		var applyCookie = function (cookie, diag) {
			if (!cookie) {
				cb(null, false, { origCookie: "no", sw: diag, uaKey: uaKey });
				return;
			}
			var headers = {};
			if (origHeaders) {
				for (var k in origHeaders) {
					if (Object.prototype.hasOwnProperty.call(origHeaders, k)) {
						headers[k] = origHeaders[k];
					}
				}
			}
			headers[cookieKey] = cookie;
			headers[uaKey] = BROWSER_UA;
			cb(headers, true, { origCookie: "no", sw: diag, uaKey: uaKey });
		};

		var cachedCookie = null;
		var cachedExpires = 0;
		try {
			cachedCookie = $persistentStore.read(COOKIE_CACHE_KEY);
			cachedExpires = Number($persistentStore.read(COOKIE_EXPIRES_KEY) || "0");
		} catch (_) {}

		if (cachedCookie && isFinite(cachedExpires) && cachedExpires > Date.now()) {
			Logger.debug("Using cached YouTube browser cookies");
			applyCookie(cachedCookie, "cached");
			return;
		}

		Logger.info("Fetching fresh YouTube browser cookies from sw.js");
		fetchSwJsCookies(function (freshCookie, diag) {
			applyCookie(freshCookie, diag);
		});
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

	function encodeTag(fieldNo, wireType) {
		var out = [];
		writeVarint(fieldNo * 8 + wireType, out);
		return new Uint8Array(out);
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
				// Start group: skip until matching end group (wireType 4)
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
			if (targetFields[f.fieldNo] && f.wireType === 0) {
				continue;
			}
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
				Logger.debug("AutoCC disabled, skipping player request");
				finish({});
				return;
			}
			var contentType = String(getHeader($request.headers, "content-type") || "").split(";")[0].trim().toLowerCase();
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

		// 2. GET /api/timedtext -> cache source lang, inject tlang, Dual subtype, BrowserHeaders
		if (
			method === "GET" &&
			(url.hostname === "www.youtube.com" || url.hostname === "m.youtube.com") &&
			url.pathname === "/api/timedtext"
		) {
			var v = url.get("v");
			var lang = url.get("lang");
			var tlang = url.get("tlang");
			Logger.info("timedtext", { v: v, lang: lang, tlang: tlang });

			if (v && lang && !tlang) {
				saveLangCache(v, lang);
				if (Settings.AutoTranslate && !isChinese(lang)) {
					url.set("tlang", Settings.TargetLang);
					tlang = Settings.TargetLang;
					Logger.info("Auto-translate injected tlang=" + tlang);
				}
			}

			if (tlang) {
				if (Settings.DualSub && !sameBaseLang(lang, tlang)) {
					url.set("subtype", "Dual");
					Logger.info("DualSub enabled, added subtype=Dual");
				}
				ensureBrowserHeaders($request.headers, function (newHeaders, headersChanged, diagInfo) {
					var info = diagInfo || {};
					var outHeaders = headersChanged && newHeaders ? newHeaders : $request.headers;
					var ckRaw = getHeader(outHeaders, "cookie") || "";
					var ckNames = [];
					if (ckRaw) {
						var ckParts = String(ckRaw).split(";");
						for (var ci = 0; ci < ckParts.length; ci++) {
							var cp = ckParts[ci].trim();
							var ceq = cp.indexOf("=");
							if (ceq > 0) ckNames.push(cp.slice(0, ceq));
						}
					}
					var hdrKeys = outHeaders ? Object.keys(outHeaders).join(",") : "";
					notifyDebug(
						(lang || "?") + " -> " + tlang + " fmt=" + (url.get("fmt") || "-") + " kind=" + (url.get("kind") || "-"),
						"sw=" + (info.sw || "?") +
							" ck=" + (ckNames.length ? ckNames.join(",") : "none") +
							" hdrs=" + hdrKeys
					);
					if (url.changed || headersChanged) {
						finish({
							url: url.toString(),
							headers: outHeaders,
						});
					} else {
						finish({});
					}
				});
				return;
			}

			finish(url.changed ? { url: url.toString() } : {});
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
