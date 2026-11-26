// P3 widget core: deterministic matcher + fail-closed status gate (docs/WIDGET_SPEC.md).
export { matchFaq, scoreQuestion, normalize, MATCH_THRESHOLD, AMBIGUITY_MARGIN } from "./matcher.js";
export { evaluateAnswer, type WidgetVerdict } from "./gate.js";
export { createWidgetUI, type PanelState, type WidgetUI } from "./ui.js";
export { bootWidget, resolveBootArgs } from "./bundle.js";
export { WIDGET_PLACEHOLDER } from "./placeholder.js";
