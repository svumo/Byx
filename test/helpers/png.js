// Real image bytes for tests of the image rule (images.js sniffs the magic bytes, so made-up bytes no longer pass).
//   PNG / PNG_BUF: a real 1x1 PNG. PNG_BIG: the PNG signature plus 300 bytes of 0x07 (base64 over 256 characters, e.g. to test redaction of long image data).
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PNG_BIG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 7)]).toString("base64");
module.exports = { PNG, PNG_BUF: Buffer.from(PNG, "base64"), PNG_BIG };
