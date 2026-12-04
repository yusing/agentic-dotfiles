import { WorkItemsPanel } from "../../lib/work-items/panel.js";
import { provider } from "./provider.js";

export default class OpenProject extends WorkItemsPanel {
  init(_props, cx) {
    super.init(provider, cx);
  }
}
