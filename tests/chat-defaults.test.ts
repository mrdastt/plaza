import { expect, it } from "vitest";
import { skippedModules } from "../shared/modules";

it("gives a chat without a plaza.skip label every part", () => {
  expect([...skippedModules({ "other.label": "x" })]).toEqual([]);
});
