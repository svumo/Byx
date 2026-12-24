// Bring a box's children in line with a list without rebuilding what has not changed: a redraw then never takes the focus out of a field, disarms an armed
// button or closes an opened section. Each item is [key, signature, build, update?]: the node is kept while its signature is the same; update(node) runs every time.
export function patch(box, items) {
  const have = new Map([...box.children].map((n) => [n.dataset.key, n]));
  let at = box.firstChild;
  for (const [key, sig, build, update] of items) {
    let node = have.get(String(key));
    if (!node || node.dataset.sig !== String(sig)) { node = build(); node.dataset.key = String(key); node.dataset.sig = String(sig); }
    if (node === at) at = node.nextSibling; else box.insertBefore(node, at);
    if (update) update(node);
  }
  while (at) { const next = at.nextSibling; at.remove(); at = next; }
}
