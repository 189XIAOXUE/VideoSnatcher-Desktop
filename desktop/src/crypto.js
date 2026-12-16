'use strict';
/**
 * 传输加密模块（与服务端 crypto_service.py / 安卓 CryptoUtil.java 完全对称）。
 * AES-256-GCM：信封 {"__enc": base64(nonce[12] + ciphertext+tag), "__z"?:1}
 * 密钥：32 字节 hex，SHA-256 派生的等价实现（与服务端 _key() 一致）。
 * 压缩：明文 >=256 字节时先 deflate，若压缩后 base64 明显更短则置 __z=1。
 */
const crypto = require('crypto');
const zlib = require('zlib');

// 分段拼接，避免明文长字符串直接出现在二进制里（与安卓构建注入值一致）
const KEY_HEX = [
  '5f3a9c1e', '7b2d4f6a', '8e0c1b3d', '5f7a9e2c',
  '4d6b8f0a', '1c3e5d7f', '9b2a4c6e', '8d0f1'
].join('');

function getKey() {
  let raw;
  try { raw = Buffer.from(KEY_HEX, 'hex'); } catch (e) { raw = Buffer.alloc(0); }
  if (raw.length === 32) return raw;
  return crypto.createHash('sha256').update(KEY_HEX).digest();
}
const KEY = getKey();

function encryptBytes(plainBuf) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, nonce);
  const ct = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([nonce, ct, tag]).toString('base64');
}

function decryptBytes(b64) {
  const buf = Buffer.from(b64, 'base64');
  const nonce = buf.subarray(0, 12);
  const tag = buf.subarray(buf.length - 16);
  const ct = buf.subarray(12, buf.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

/** 把 JSON 对象封装成密文信封（对应 CryptoUtil.sealJson）。 */
function sealJson(obj) {
  const plain = JSON.stringify(obj || {});
  const raw = Buffer.from(plain, 'utf8');
  if (raw.length >= 256) {
    const packed = zlib.deflateSync(raw);
    const b64 = packed.toString('base64');
    if (b64.length < raw.length * 0.92) {
      return { __enc: encryptBytes(Buffer.from(b64, 'utf8')), __z: 1 };
    }
  }
  return { __enc: encryptBytes(raw) };
}

/** 解密封装（对应 CryptoUtil.unsealJson），返回解析后的对象。 */
function unsealJson(wrapper) {
  if (!wrapper || !wrapper.__enc) return wrapper;
  let payload = decryptBytes(wrapper.__enc).toString('utf8');
  if (wrapper.__z === 1 || wrapper.__z === '1') {
    payload = zlib.inflateSync(Buffer.from(payload, 'utf8')).toString('utf8');
  }
  try { return JSON.parse(payload); } catch (e) { return { raw: payload }; }
}

module.exports = { sealJson, unsealJson, encryptBytes, decryptBytes, KEY_HEX };
