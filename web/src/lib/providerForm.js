// The "add a provider" form on Settings > Accounts: pure helpers (tested in node, test/v2-custom-providers.test.js). The server checks everything again (v2/custom-providers.js);
// these only keep the form honest and fill it in.

/** A short name from the display name: "My DeepSeek!" -> "my-deepseek". Starts with a letter, 2 to 24 characters. */
export function slugId(label) {
  let s = String(label || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!/^[a-z]/.test(s)) s = s ? "p-" + s : "";
  return s.slice(0, 24).replace(/-+$/, "");
}
/** A new form, filled in from a preset ({ id, label, baseUrl, modelsUrl } from the server). Models are left empty: the provider's own list is loaded with Test. */
export function formFrom(preset, old) {
  if (old) return { id: old.id, label: old.label, preset: old.preset, baseUrl: old.baseUrl, modelsUrl: old.modelsUrl || "", key: "", haiku: old.models.haiku || "", sonnet: old.models.sonnet || "", opus: old.models.opus || "", modelList: old.modelList || [], editing: true, hasKey: !!old.hasKey };
  const p = preset || {};
  return { id: "", label: p.id && p.id !== "custom" ? p.label.replace(/ \(.*$/, "") : "", preset: p.id || "custom", baseUrl: p.baseUrl || "", modelsUrl: p.modelsUrl || "", key: "", haiku: "", sonnet: "", opus: "", modelList: [], editing: false, hasKey: false };
}
/** The body the server's save and test calls take. The key is left out when the box was left empty (an edit keeps the saved one). */
export function bodyOf(f) {
  const out = { id: f.id || slugId(f.label), label: String(f.label || "").trim(), preset: f.preset, baseUrl: String(f.baseUrl || "").trim(), modelsUrl: String(f.modelsUrl || "").trim(), models: { haiku: f.haiku.trim(), sonnet: f.sonnet.trim(), opus: f.opus.trim() }, modelList: f.modelList || [] };
  if (f.key && f.key.trim()) out.key = f.key.trim();
  return out;
}
/** "" when the form can be sent, else the first thing to fix, in a sentence. (Test needs the endpoint and a key; Save also needs a name and a model.) */
export function formIssue(f, { forTest = false, taken = [] } = {}) {
  if (!forTest && !String(f.label || "").trim()) return "Give the provider a name.";
  if (!String(f.baseUrl || "").trim()) return "Paste the provider's endpoint.";
  if (!f.key.trim() && !f.hasKey && f.preset !== "local") return "Paste the provider's API key.";
  if (!forTest) {
    const id = f.id || slugId(f.label);
    if (!id || id.length < 2) return "Use a name with at least two letters or digits.";
    if (!f.editing && taken.includes(id)) return "There is already an account called " + id + ".";
    if (!f.haiku.trim() && !f.sonnet.trim() && !f.opus.trim() && !(f.modelList || []).length) return "Pick a model: use Test and load models, or type its name.";
  }
  return "";
}
/** What a model box offers while you type: the provider's loaded list. */
export const modelOptions = (f) => (f.modelList || []).slice(0, 300);
