// Sync's secret rules (sync-redact.js, spec 8 "Secret filtering"; strawman section 9): every one of the 17 text rules and the JSON key rule, each with secrets it must catch
// and look-alikes it must leave alone; then the Desktop's line cleaning and the Server's re-check. Every "secret" here is fake and built by joining pieces, so no
// whole token shape sits in this file (push protection and secret scanners stay quiet).
const test = require("node:test");
const assert = require("node:assert");
const R = require("../server/sync-redact");

const mix = (n) => { const s = "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7"; let o = ""; while (o.length < n) o += s; return o.slice(0, n); };
const UP = (n) => { const s = "ABCDEFGHJKLMNPQRSTUVWXYZ234567"; let o = ""; while (o.length < n) o += s; return o.slice(0, n); };
const red = (s) => R.redactText(s);
const M = (k) => "[redacted: " + k + "]";
const REF = (name) => "$" + "{" + name + "}";      // a shell reference to a variable, never a value

// rule id -> { yes: [[input, expected output]], no: [inputs left as they are] }
const CASES = {
  "private-key": {
    yes: [
      ["-----BEGIN " + "RSA PRIVATE KEY-----\n" + mix(64) + "\n-----END " + "RSA PRIVATE KEY-----", M("private-key")],
      ["key:\n-----BEGIN " + "OPENSSH PRIVATE KEY-----\n" + mix(70) + "\n" + mix(70) + "\n-----END " + "OPENSSH PRIVATE KEY-----\nafter", "key:\n" + M("private-key") + "\nafter"],
      ["-----BEGIN " + "PRIVATE KEY-----\n" + mix(40) + "\n(the rest was cut)", M("private-key")],      // a block cut short: redacted to the end
      ["-----BEGIN " + "EC PRIVATE KEY-----\n" + mix(40) + "\n-----END " + "EC PRIVATE KEY-----", M("private-key")],
    ],
    no: ["-----BEGIN " + "PUBLIC KEY-----\n" + mix(64) + "\n-----END PUBLIC KEY-----", "-----BEGIN CERTIFICATE-----\n" + mix(64) + "\n-----END CERTIFICATE-----", "the private key lives in the keychain"],
  },
  anthropic: {
    yes: [["use " + "sk-" + "ant-" + "api03-" + mix(40) + " here", "use " + M("anthropic") + " here"], ["KEY:" + "sk-" + "ant-" + "admin01-" + mix(30), "KEY:" + M("anthropic")]],
    no: ["sk-" + "ant-" + "short", "mask-" + "ant-" + mix(30), "the sk-ant- prefix"],
  },
  openai: {
    yes: [["sk-" + "proj-" + mix(48), M("openai")], ["token sk-" + mix(48) + ".", "token " + M("openai") + "."], ["sk-" + "svcacct-" + mix(40), M("openai")]],
    no: ["task-" + mix(40), "disk-" + mix(40), "sk-" + mix(20), "risk-" + mix(40)],
  },
  github: {
    yes: [["ghp_" + mix(36), M("github")], ["gho_" + mix(36) + " x", M("github") + " x"], ["github_pat_" + mix(22) + "_" + mix(59), M("github")], ["(ghs_" + mix(40) + ")", "(" + M("github") + ")"]],
    no: ["ghp_" + mix(20), "xghp_" + mix(36), "github_pat_short", "ghx_" + mix(36)],
  },
  gitlab: { yes: [["glpat-" + mix(20), M("gitlab")], ["token=glpat-" + mix(26) + "&x", "token=" + M("gitlab") + "&x"]], no: ["glpat-" + mix(8), "xglpat-" + mix(20)] },
  "aws-key-id": {
    yes: [["AKIA" + UP(16), M("aws-key-id")], ["id ASIA" + UP(16) + " end", "id " + M("aws-key-id") + " end"]],
    no: ["AKIA" + UP(10), "XAKIA" + UP(16), "AKIA" + UP(17), "akia" + UP(16).toLowerCase()],
  },
  "aws-secret": {
    yes: [["aws_secret_access_key = " + mix(40), "aws_secret_access_key = " + M("aws-secret")], ["AWS_SECRET_ACCESS_KEY: \"" + mix(40), "AWS_SECRET_ACCESS_KEY: \"" + M("aws-secret")]],
    no: ["aws_secret_access_key = short", "the aws_secret_access_key setting"],
  },
  "google-api": { yes: [["AIza" + mix(35), M("google-api")], ["key=AIza" + mix(35) + "&q=1", "key=" + M("google-api") + "&q=1"]], no: ["AIza" + mix(20), "xAIza" + mix(35)] },
  slack: {
    yes: [["xoxb-" + "1234567890-" + mix(24), M("slack")], ["post to https://hooks.slack.com/services/" + "T000/B000/" + mix(24), "post to " + M("slack")], ["xoxp-" + mix(30), M("slack")]],
    no: ["xoxb-" + "short", "https://hooks.slack.com/other/thing", "xoxz-" + mix(30)],
  },
  stripe: { yes: [["sk_" + "live_" + mix(24), M("stripe")], ["rk_" + "test_" + mix(30), M("stripe")]], no: ["sk_live_" + "short", "desk_" + "live_" + mix(24), "sk_prod_" + mix(24)] },
  "package-registry": {
    yes: [["npm_" + mix(36), M("package-registry")], ["pypi-" + "AgEIcHlwaS5vcmc" + mix(60), M("package-registry")], ["hf_" + mix(34), M("package-registry")]],
    no: ["npm_" + mix(10), "npm_" + mix(40), "hf_" + mix(10), "pypi-" + mix(60), "my_npm_" + "x"],
  },
  tailscale: { yes: [["tskey-" + "auth-" + mix(12) + "-" + mix(30), M("tailscale")], ["tskey-" + "api-" + mix(20), M("tailscale")]], no: ["tskey-" + "auth-short", "tskey-" + "AUTH-" + mix(20), "notskey-" + "auth-" + mix(20)] },
  jwt: {
    yes: [["eyJ" + mix(20) + ".eyJ" + mix(30) + "." + mix(43), M("jwt")], ["Cookie: s=eyJ" + mix(12) + ".eyJ" + mix(12) + "." + mix(12) + ";", "Cookie: s=" + M("jwt") + ";"]],
    no: ["eyJ" + mix(20), "eyJ" + mix(20) + "." + mix(20) + "." + mix(20), "eyJabc.eyJdef.ghi"],
  },
  bearer: {
    yes: [["Authorization: Bearer " + mix(40), "Authorization: Bearer " + M("bearer")], ["proxy-authorization=basic " + mix(24), "proxy-authorization=basic " + M("bearer")], ["-H \"authorization: token " + mix(30) + "\"", "-H \"authorization: token " + M("bearer") + "\""]],
    no: ["Authorization: Bearer $TOKEN", "Authorization: Bearer <token>", "a Bearer token goes in the header", "Authorization: Bearer short"],
  },
  "url-password": {
    yes: [["postgres://admin:" + "s3cret" + "pw@db.example.com/app", "postgres://admin:" + M("url-password") + "@db.example.com/app"], ["git clone https://me:" + mix(20) + "@git.example.com/r.git", "git clone https://me:" + M("url-password") + "@git.example.com/r.git"]],
    no: ["https://example.com/a:b:c", "ssh://git@example.com/repo", "https://user@example.com/x", "http://host:8080/path"],
  },
  otpauth: {
    yes: [["otpauth://totp/Byx:me?secret=" + UP(32) + "&issuer=Byx", "otpauth://totp/Byx:me?secret=" + M("otpauth") + "&issuer=Byx"], ["otpauth://totp/x?issuer=X&secret=" + UP(16), "otpauth://totp/x?issuer=X&secret=" + M("otpauth")]],
    no: ["otpauth://totp/x?issuer=Byx", "otpauth://totp/x?secret=SHORT", "secret=" + UP(32)],
  },
  "env-line": {
    yes: [
      ["export DB_PASSWORD=" + "hunter2" + "hunter2", "export DB_PASSWORD=" + M("env-line")],
      ["$env:GITHUB_TOKEN=\"" + mix(20) + "\"", "$env:GITHUB_TOKEN=\"" + M("env-line") + "\""],
      ["set ZOHO_CLIENT_SECRET=" + mix(16), "set ZOHO_CLIENT_SECRET=" + M("env-line")],
      ["line one\nAPI_KEY='" + mix(12) + "'\nline three", "line one\nAPI_KEY='" + M("env-line") + "'\nline three"],
      ["STRIPE_KEY_2 = " + mix(12), "STRIPE_KEY_2 = " + M("env-line")],
    ],
    no: ["MAX_TOKENS=8000", "TOKEN_PATH=/home/me/.tok", "API_KEY=" + REF("API_KEY"), "API_KEY=your-key-here", "API_KEY=<paste here>", "db_password=lowercase12345", "PASSWORD=short", "SESSION_TOKEN_ID=" + mix(20), "API_KEY=" + mix(12) + " # and a comment", "echo API_KEY=" + mix(12), "SECRET_ENC=" + mix(20)],
  },
};

test("there are 17 text rules plus the JSON key rule, each with a distinct id, and every one has cases here", () => {
  assert.equal(R.RULES.length, 17);
  assert.equal(new Set(R.RULES.map((r) => r.id)).size, 17);
  assert.deepEqual(Object.keys(CASES).sort(), R.RULES.map((r) => r.id).sort(), "every rule is tested");
  assert.equal(R.KEY_RULE.id, "key-name");
  assert.ok(Number.isInteger(R.RULES_VERSION) && R.RULES_VERSION >= 1);
});

for (const [id, c] of Object.entries(CASES)) {
  test("rule " + id + ": catches its secrets and leaves the look-alikes", () => {
    for (const [input, want] of c.yes) {
      const r = red(input);
      assert.equal(r.text, want, id + " on " + JSON.stringify(input.slice(0, 40)));
      assert.ok(r.hits[id] >= 1, id + " is counted");
      assert.equal(R.countHits(red(r.text).hits), 0, "redacted text has nothing left to catch (" + id + ")");
    }
    for (const input of c.no) { const r = red(input); assert.equal(r.text, input, id + " must leave " + JSON.stringify(input.slice(0, 40))); assert.equal(R.countHits(r.hits), 0, input); }
  });
}

test("several secrets in one string, each named; one rule does not eat another's match", () => {
  const s = "a=" + "ghp_" + mix(36) + " b=" + "sk-" + "ant-" + mix(30) + "\nexport NPM_TOKEN=" + "npm_" + mix(36);
  const r = red(s);
  assert.equal(r.text, "a=" + M("github") + " b=" + M("anthropic") + "\nexport NPM_TOKEN=" + M("package-registry"));
  assert.deepEqual(r.hits, { github: 1, anthropic: 1, "package-registry": 1 });
});

test("the key rule: a value under a key named like a secret (8+ characters, not a placeholder or number)", () => {
  const yes = [{ password: "hunter2" + "hunter2" }, { api_key: mix(20) }, { accessToken: mix(12) }, { client_secret: mix(30) }, { "x-auth-token": mix(16) }, { private_key: mix(40) }, { nested: { refresh_token: mix(20) } }];
  for (const o of yes) {
    const r = R.redactValue(o), flat = JSON.stringify(r.value);
    assert.match(flat, /\[redacted: key-name\]/, JSON.stringify(Object.keys(o)));
    assert.equal(r.hits["key-name"], 1);
  }
  const no = [{ password: "12345678" }, { password: "<your password>" }, { token: "short" }, { max_tokens: "200000000" }, { input_tokens: 123456789 }, { tokenizer: mix(20) }, { password: REF("PASSWORD") }, { secret: true }, { passwordHint: mix(20) }];
  for (const o of no) { const r = R.redactValue(o); assert.deepEqual(r.value, o, JSON.stringify(o)); assert.equal(R.countHits(r.hits), 0); }
});

test("structural ids are never touched, even when they look like a secret; strings inside arrays and objects are", () => {
  const id = "sk-" + "proj-" + mix(48);
  const r = R.redactValue({ uuid: id, parentUuid: id, sessionId: id, tool_use_id: id, message: { content: [{ type: "text", text: "use " + id }] } });
  assert.equal(r.value.uuid, id); assert.equal(r.value.tool_use_id, id);
  assert.equal(r.value.message.content[0].text, "use " + M("openai"));
});

test("cleanLine (the Desktop): secrets redacted inside tool output with real newlines, signatures dropped, long strings clipped, pictures handed out by hash", () => {
  const tool = { type: "user", uuid: "u1", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "cat .env\nDB_PASSWORD=" + mix(14) + "\nPORT=8080" }] } };
  const c1 = R.cleanLine(JSON.stringify(tool));
  assert.equal(JSON.parse(c1.line).message.content[0].content, "cat .env\nDB_PASSWORD=" + M("env-line") + "\nPORT=8080"); assert.deepEqual(c1.hits, { "env-line": 1 });
  const think = { type: "assistant", uuid: "a1", message: { content: [{ type: "thinking", thinking: "hmm", signature: mix(200) }, { type: "reasoning", encrypted_content: mix(100) }] } };
  const c2 = JSON.parse(R.cleanLine(JSON.stringify(think)).line);
  assert.equal(c2.message.content[0].signature, undefined, "signature dropped"); assert.equal(c2.message.content[1].encrypted_content, undefined, "encrypted_content dropped"); assert.equal(c2.message.content[0].thinking, "hmm");
  const big = R.cleanLine(JSON.stringify({ type: "user", text: "x".repeat(R.STRING_MAX + 10) }));
  assert.match(JSON.parse(big.line).text, /\n\[cut: 10 more characters\]$/);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]), seen = [];
  const img = { type: "user", message: { content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") } }] } };
  const c3 = R.cleanLine(JSON.stringify(img), { image: (buf, type) => { seen.push([buf.length, type]); return R.sha256(buf); } });
  assert.deepEqual(JSON.parse(c3.line).message.content[0].source, { type: "byx-image", sha256: R.sha256(png), media_type: "image/png", bytes: png.length });
  assert.deepEqual(seen, [[png.length, "image/png"]]); assert.deepEqual(c3.images, [R.sha256(png)]);
  assert.deepEqual(JSON.parse(R.cleanLine(JSON.stringify(img)).line).message.content[0].source, { type: "omitted", media_type: "image/png", bytes: png.length }, "no image handler: the picture is left out");
  const du = R.cleanLine(JSON.stringify({ type: "x", url: "data:image/png;base64," + png.toString("base64") }), { image: () => "f".repeat(64) });
  assert.equal(JSON.parse(du.line).url, "[image: sha256:" + "f".repeat(64) + "]");
  assert.equal(R.cleanLine(JSON.stringify(tool)).line, c1.line, "deterministic: a resend makes the same bytes (and so the same hash)");
});

test("cleanLine: a line that is not JSON goes as byx-raw (redacted); a cleaned line over 512 KiB becomes a stub", () => {
  const raw = R.cleanLine("not json: " + "ghp_" + mix(36));
  assert.deepEqual(JSON.parse(raw.line), { type: "byx-raw", text: "not json: " + M("github") });
  const many = { type: "assistant", uuid: "u9", timestamp: "2026-11-27T00:00:00Z", message: { content: Array.from({ length: 12 }, () => ({ type: "text", text: "y".repeat(R.STRING_MAX - 10) })) } };
  const s = R.cleanLine(JSON.stringify(many));
  assert.equal(s.stub, true); const j = JSON.parse(s.line);
  assert.deepEqual([j.type, j.uuid, j.timestamp, j.byxOmitted], ["assistant", "u9", "2026-11-27T00:00:00Z", "too-large"]); assert.ok(j.bytes > R.LINE_MAX);
  assert.ok(!s.line.includes("\n"), "a cleaned line is one line");
});

test("recheckLine (the Server): a clean line is stored byte for byte; a secret is redacted; garbage, arrays, raw newlines and oversize lines are refused; inline pictures go", () => {
  const clean = JSON.stringify({ type: "user", text: "café ok", n: 1 }).replace("café", "caf\\u00e9");      // an escape JSON.stringify would not write: kept as it came
  const r1 = R.recheckLine(clean); assert.equal(r1.ok, true); assert.equal(r1.line, clean); assert.equal(r1.changed, false);
  const leaked = JSON.stringify({ type: "user", text: "Authorization: Bearer " + mix(40) });
  const r2 = R.recheckLine(leaked); assert.equal(r2.ok, true); assert.equal(r2.changed, true); assert.equal(JSON.parse(r2.line).text, "Authorization: Bearer " + M("bearer")); assert.deepEqual(r2.hits, { bearer: 1 });
  for (const bad of ["not json", "[1,2]", "\"text\"", "null", "{\"a\":1}\n{\"b\":2}", "{\"a\":\r1}"]) assert.equal(R.recheckLine(bad).code, "bad_line", JSON.stringify(bad));
  assert.equal(R.recheckLine("{\"a\":\"" + "z".repeat(R.LINE_MAX) + "\"}").code, "line_too_large");
  const r3 = R.recheckLine(JSON.stringify({ type: "user", source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" } }));
  assert.deepEqual(JSON.parse(r3.line).source, { type: "omitted", media_type: "image/png", bytes: 5 }, "a picture inline in a line is not stored (pictures go up on their own)");
  assert.equal(R.recheckLine(R.cleanLine(leaked).line).changed, false, "what the Desktop cleaned passes the Server's check unchanged");
});

test("known misses stay misses (the switch-on text says so): prose passwords, plain high-entropy strings, custom formats", () => {
  for (const s of ["the password is hunter2", "commit " + "0123456789abcdef".repeat(2) + "01234567", mix(64), "my custom token CUST-" + mix(30)]) assert.equal(red(s).text, s);
});

test("cleanLine: a picture inside a tool_result (Claude Code's Read of a .png, an MCP screenshot) goes by hash like a pasted one; its bytes never stay in the line", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 4)]), b64 = png.toString("base64");
  const line = JSON.stringify({ type: "user", uuid: "u9", message: { content: [{ type: "tool_result", tool_use_id: "t9", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: b64 } }, { type: "text", text: "shot" }] }] } });
  const c = R.cleanLine(line, { image: (buf) => R.sha256(buf) }), out = JSON.parse(c.line).message.content[0].content;
  assert.deepEqual(out[0].source, { type: "byx-image", sha256: R.sha256(png), media_type: "image/png", bytes: png.length }); assert.deepEqual(c.images, [R.sha256(png)]);
  assert.ok(!c.line.includes(b64)); assert.ok(!R.cleanLine(line).line.includes(b64), "no image handler: left out, not sent");
  const back = R.recheckLine(line); assert.ok(back.ok && !back.line.includes(b64), "the Server's re-check drops raw bytes an older Desktop sent");
});

test("cleanLine: GitHub Copilot's session.binary_asset (base64 picture bytes on their own line) goes by hash like a Claude image source; the Server re-check drops raw bytes an older Desktop sent", () => {
  // a synthetic line in the shape copilot 1.0.114 writes (never a real session's bytes): the tool result after it names the asset in binaryResultsForLlm
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 5)]), b64 = png.toString("base64"), asset = "sha256:" + R.sha256(png);
  const line = JSON.stringify({ type: "session.binary_asset", data: { assetId: asset, type: "image", mimeType: "image/png", byteLength: png.length, data: b64, description: "Image file at path /w/shot.png, token ghp_" + mix(36) }, id: "07292b53-0000-4000-8000-000000000001", timestamp: "2026-11-30T00:00:00.000Z", parentId: "07292b53-0000-4000-8000-000000000000" });
  const seen = [], c = R.cleanLine(line, { image: (buf, type) => { seen.push([buf.length, type]); return R.sha256(buf); } }), d = JSON.parse(c.line).data;
  assert.deepEqual(d, { type: "byx-image", sha256: R.sha256(png), media_type: "image/png", bytes: png.length, assetId: asset, description: "Image file at path /w/shot.png, token " + M("github") });
  assert.deepEqual(seen, [[png.length, "image/png"]]); assert.deepEqual(c.images, [R.sha256(png)]); assert.ok(!c.line.includes(b64));
  assert.equal(JSON.parse(c.line).type, "session.binary_asset", "the event itself stays, so the record reads the same");
  const off = JSON.parse(R.cleanLine(line).line).data;
  assert.deepEqual([off.type, off.media_type, off.bytes, off.assetId], ["omitted", "image/png", png.length, asset], "no image handler (Include images off): left out, not sent");
  const back = R.recheckLine(line); assert.ok(back.ok && back.changed && !back.line.includes(b64)); assert.equal(JSON.parse(back.line).data.type, "omitted");
  assert.equal(R.recheckLine(c.line).changed, false, "what the Desktop cleaned passes the Server's check unchanged");
  // an MCP tool's image content has the same shape: caught wherever it sits
  const mcp = R.cleanLine(JSON.stringify({ type: "x", result: { content: [{ type: "image", data: b64, mimeType: "image/png" }, { type: "text", text: "ok" }] } }), { image: (buf) => R.sha256(buf) });
  assert.deepEqual(JSON.parse(mcp.line).result.content[0], { type: "byx-image", sha256: R.sha256(png), media_type: "image/png", bytes: png.length });
});

test("cleanLine: Codex's input_image (a data: URL) in a tool output or a user message, any image type or case, and a data: URL inside a longer string, never stay as base64", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 6)]), b64 = png.toString("base64"), h = R.sha256(png);
  const handler = (buf, type) => (type === "image/png" ? R.sha256(buf) : null);      // like the Desktop's: only png, jpeg, gif and webp go up
  const out = { type: "response_item", payload: { type: "function_call_output", call_id: "v1", output: [{ type: "input_text", text: "here it is" }, { type: "input_image", image_url: "data:image/png;base64," + b64 }] } };
  const c1 = R.cleanLine(JSON.stringify(out), { image: handler });
  assert.equal(JSON.parse(c1.line).payload.output[1].image_url, "[image: sha256:" + h + "]"); assert.deepEqual(c1.images, [h]); assert.ok(!c1.line.includes(b64));
  const user = { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_image", image_url: "data:image/PNG;base64," + b64 }, { type: "input_image", image_url: "data:image/svg+xml;base64," + b64 }] } };
  const c2 = JSON.parse(R.cleanLine(JSON.stringify(user), { image: handler }).line).payload.content;
  assert.deepEqual(c2.map((x) => x.image_url), ["[image: sha256:" + h + "]", "[image: omitted]"], "upper-case type caught; a type the Desktop does not send is left out");
  const text = { type: "x", output: "<img src=\"data:image/png;base64," + b64 + "\"> and done" };
  const c3 = R.cleanLine(JSON.stringify(text), { image: handler });
  assert.equal(JSON.parse(c3.line).output, "<img src=\"[image: sha256:" + h + "]\"> and done"); assert.ok(!c3.line.includes(b64));
  const back = R.recheckLine(JSON.stringify(user)); assert.ok(back.ok && !back.line.includes(b64), "the Server's re-check drops them too");
  assert.equal(R.recheckLine(R.cleanLine(JSON.stringify(text)).line).changed, false);
  assert.equal(R.redactValue({ t: "the prefix data:image/png;base64,abc in prose" }).changed, false, "inside a longer string, a stub too short to be a picture is left alone");
});

test("cleanLine: GitHub Copilot's encrypted reasoning (reasoningOpaque, encryptedContent, reasoning_opaque) becomes a short marker, never raw base64; the Server re-check does the same for an older Desktop", () => {
  // synthetic lines in the shapes copilot 1.0.114 writes (field names and nesting only; the blobs here are made up): assistant.message keeps reasoningOpaque and
  // encryptedContent, its reasoningBlocks hold encrypted_content or a signature, and the model.* lines carry reasoning_opaque and encrypted_content
  const blob = Buffer.from(mix(900)).toString("base64"), MK = R.REASONING_MARK;
  assert.equal(MK, "[encrypted reasoning: omitted]");
  const am = JSON.stringify({ type: "assistant.message", data: { messageId: "m1", content: "Done.", reasoningOpaque: blob, encryptedContent: blob, reasoningBlocks: { blocks: [{ type: "reasoning", encrypted_content: blob }, { type: "thinking", thinking: "", signature: blob }] }, toolRequests: [] }, id: "07292b53-0000-4000-8000-000000000010", timestamp: "2026-11-30T00:00:00.000Z" });
  const c = R.cleanLine(am), d = JSON.parse(c.line).data;
  assert.ok(!c.line.includes(blob), "no blob in the cleaned line");
  assert.equal(d.reasoningOpaque, MK, "kept as a marker, so the reader still shows redacted thinking"); assert.equal(d.encryptedContent, MK);
  assert.equal(d.reasoningBlocks.blocks[0].encrypted_content, undefined); assert.equal(d.reasoningBlocks.blocks[1].signature, undefined);
  assert.equal(d.content, "Done."); assert.deepEqual(c.hits, {}, "not a secret: no redaction count");
  const mm = JSON.stringify({ type: "model.message", data: { message: { role: "assistant", reasoning_opaque: blob, encrypted_content: blob } } });
  const m = JSON.parse(R.cleanLine(mm).line).data.message;
  assert.equal(m.reasoning_opaque, MK); assert.equal(m.encrypted_content, undefined);
  const back = R.recheckLine(am); assert.ok(back.ok && back.changed && !back.line.includes(blob), "the Server's re-check replaces a blob an older Desktop sent");
  assert.equal(JSON.parse(back.line).data.reasoningOpaque, MK);
  assert.equal(R.recheckLine(c.line).changed, false, "what the Desktop cleaned passes the Server's check unchanged");
  assert.equal(JSON.parse(R.cleanLine(JSON.stringify({ type: "x", reasoningOpaque: "" })).line).reasoningOpaque, "", "an empty value is left as it is");
});
