// Dev-only gallery of the shared primitives (R4, spec 5.6 items 3 to 11, 15, 16) for the UI check: every builder in both themes. Not shipped.
import "../src/tokens.css";
import "../src/components.css";
import { h } from "../src/lib/dom.js";
import { pill, tag, ptag, loc, acct, segmented, button, sendButton, armedButton, card, item, kv, sec, callout, banner, meter, empty, sbEmpty, topbar } from "../src/components.js";

const theme = new URLSearchParams(location.search).get("theme") === "light" ? "light" : "dark";
document.documentElement.dataset.theme = theme;
Object.assign(document.body.style, { margin: "0", background: "var(--bg0)", color: "var(--tx)", font: "var(--t-body)" });

const row = (...kids) => h("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" } }, ...kids);
const block = (label, ...kids) => h("section", { style: { display: "grid", gap: "10px", padding: "14px 20px" } }, sec(label), ...kids);
const noop = () => {};

document.getElementById("root").append(
  topbar({ title: "Primitives", sub: "dev gallery, " + theme }, button("Ghost", { variant: "ghost" }), button("Primary", { variant: "pri" })),
  banner("need", "Needs you.", "Claude is asking a question in the terminal.", [button("Answer", { variant: "pri", size: "sm" })]),
  banner("e", "Stopped with an error.", "The terminal closed.", [button("Restart", { size: "sm" }), button("Dismiss", { variant: "ghost", size: "sm" })]),
  banner("i", "Ready.", "This chat finished while you were away."),
  banner("n", "Stopped.", "You ended this chat."),
  block("Pills", row(pill("run"), pill("need"), pill("err"), pill("idle"), pill("info"), pill("run", "3 working"))),
  block("Tags", row(tag("Opus"), tag("Default permissions", { onClick: noop }), tag("Pick a folder", { warn: true, onClick: noop }), ptag("demo-app", "var(--pc3)"),
    ptag("site", "var(--pc4)", { onClick: noop }), loc("work"), loc("lab", { off: true }), acct("alice", "var(--pc1)"))),
  block("Segmented", row(segmented({ label: "Mode", options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: "agent" }),
    segmented({ tabs: true, label: "View", options: [{ value: "chat", label: "Chat" }, { value: "term", label: "Terminal" }], value: "chat" })),
    h("div", { style: { maxWidth: "340px" } }, segmented({ tabs: true, full: true, label: "Details", options: ["Context", "Files", "Browser", "Terminals", "Process"].map((l) => ({ value: l, label: l })), value: "Context" }))),
  block("Buttons", row(button("Default"), button("Primary", { variant: "pri" }), button("Terminate", { variant: "warn" }), button("Ghost", { variant: "ghost" }),
    button("Small", { size: "sm" }), button("Tiny", { size: "xs" }), button("Disabled", { disabled: true }), armedButton({ label: "Remove", onConfirm: noop }), sendButton())),
  block("Cards and rows",
    card(h("div", { style: { padding: "12px 14px" } }, "A card")),
    card(h("div", { style: { padding: "12px 14px" } }, "The current step"), { current: true }),
    card([item("Notifications", "When a chat needs you", button("Change", { size: "sm" })), item("Theme", "Dark, light or system", tag("Dark", { onClick: noop }))], { list: true }),
    card(h("div", { style: { padding: "12px 14px" } }, kv([["Model", "Opus"], ["Folder", "~/demo-app"], ["Account", acct("alice", "var(--pc1)")]])))),
  block("Callouts", callout({ title: "Link a Server", text: "Reach the chats on your Server from here.", action: button("Link", { variant: "pri", size: "sm" }) }),
    callout({ title: "A desktop app wants to link", text: "Approve it only if you started it.", warn: true, action: button("Review", { size: "sm" }) })),
  block("Meters", row(meter(30, { label: "Context" }), meter(80, { label: "Context" }), meter(95, { label: "Context", small: true }))),
  block("Empty states", card(empty({ title: "No chats yet", text: "Start a chat in one of your folders.", action: button("New chat", { variant: "pri" }) })), sbEmpty("Nothing archived.")),
);
