import test from "node:test";
import assert from "node:assert/strict";
import {summarize} from "../src/pages/superadmin/conversions.js";

test("Sumar días y campañas, incluyendo altas sin clic", () => {
  assert.deepEqual(summarize([
    {view:10, register_click:3, demo_accepted:1, verified:1},
    {view:0, register_click:0, demo_accepted:0, verified:2}
  ]), {view:10, register_click:3, demo_accepted:1, verified:3});
  assert.equal(summarize([]).verified, 0);
});
