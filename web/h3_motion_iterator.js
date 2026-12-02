import { app } from "../../scripts/app.js";

// H3 Motion Clip: a "Guardrails:" heading above the five guardrail
// switches. ComfyUI has no label input in a node schema, so the heading is
// a non-serialized DOM widget placed before guard_anatomy.
const CLIP = "MiniMaxH3MotionClip";
const HEADER = "guardrails_header";
const FIRST = "guard_anatomy";

function addGuardrailHeader(node) {
  if (node.widgets?.some((w) => w.name === HEADER)) return;
  const box = document.createElement("div");
  box.textContent = "Guardrails:";
  box.style.cssText = "font:bold 12px/1.4 sans-serif;color:inherit;"
    + "height:20px;box-sizing:border-box;padding:4px 0 2px;"
    + "user-select:none;";
  const widget = node.addDOMWidget(HEADER, "H3MI_GUARDRAILS", box, {
    serialize: false,
    hideOnZoom: false,
    getMinHeight: () => 20,
  });
  // The Vue node grid gives every widget with computeLayoutSize an `auto`
  // row, and the prompt is also auto, so the two split the spare height.
  // A plain 20px row leaves all of it to the prompt.
  widget.computeLayoutSize = undefined;
  widget.computeSize = (width) => [width, 20];
  const at = node.widgets.indexOf(widget);
  const target = node.widgets.findIndex((w) => w.name === FIRST);
  if (at >= 0 && target >= 0) {
    node.widgets.splice(at, 1);
    node.widgets.splice(target, 0, widget);
  }
  const want = node.computeSize?.();
  if (want) {
    node.setSize([node.size[0], Math.max(node.size[1], want[1])]);
  }
}

app.registerExtension({
  name: "h3_motion_context.guardrails",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== CLIP) return;
    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onNodeCreated?.apply(this, arguments);
      addGuardrailHeader(this);
      return r;
    };

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConfigure?.apply(this, arguments);
      const want = this.computeSize?.();
      if (want) {
        this.setSize([this.size[0], Math.max(this.size[1], want[1])]);
      }
      return r;
    };
  },
});
