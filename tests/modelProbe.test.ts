import { describe, expect, test } from "bun:test";

import { classifyCompletion } from "../src/lib/modelProbe";

// Why this module exists: model choice on this gateway cannot be taken on
// faith — strong models burn hidden reasoning tokens against the same output
// budget as the code, and weak models pad answers with prose. The probe picks
// the build model by what classifyCompletion measures on a real build task.

const COMPLETE_DOC = `<!DOCTYPE html>
<html><head><title>Tip</title></head><body><h1>Tip</h1></body></html>`;

describe("classifyCompletion", () => {
  test("recognises a clean, shippable document", () => {
    const shape = classifyCompletion(COMPLETE_DOC);
    expect(shape.isCompleteDoc).toBe(true);
    expect(shape.hasDoctype).toBe(true);
    expect(shape.hasClosingHtml).toBe(true);
    expect(shape.preambleChars).toBe(0);
    expect(shape.contentChars).toBe(COMPLETE_DOC.length);
  });

  test("measures the thinking preamble a reasoning model pads in front", () => {
    const preamble = "Thinking Process:\n\n1. Analyze the request...\n\n";
    const shape = classifyCompletion(preamble + COMPLETE_DOC);
    expect(shape.isCompleteDoc).toBe(true);
    expect(shape.preambleChars).toBe(preamble.length);
    expect(shape.contentChars).toBe(COMPLETE_DOC.length);
    expect(shape.chars).toBe(preamble.length + COMPLETE_DOC.length);
  });

  test("a document wrapped in a fence counts from the fence, not the prose", () => {
    const raw = "Here you go!\n```html\n" + COMPLETE_DOC + "\n```";
    const shape = classifyCompletion(raw);
    expect(shape.isCompleteDoc).toBe(true);
    expect(shape.preambleChars).toBe("Here you go!\n".length);
  });

  test("a truncated build (cut off before </html>) is NOT complete", () => {
    const shape = classifyCompletion(COMPLETE_DOC.slice(0, -20));
    expect(shape.isCompleteDoc).toBe(false);
    expect(shape.hasClosingHtml).toBe(false);
    expect(shape.hasDoctype).toBe(true);
  });

  test("prose without a document scores zero, not undefined", () => {
    const shape = classifyCompletion("I cannot build that right now.");
    expect(shape.isCompleteDoc).toBe(false);
    expect(shape.hasDoctype).toBe(false);
    expect(shape.chars).toBe(30);
    expect(shape.preambleChars).toBe(0);
  });

  test("empty and missing responses are safe to classify", () => {
    for (const input of ["", "   ", undefined, null]) {
      const shape = classifyCompletion(input);
      expect(shape.isCompleteDoc).toBe(false);
      expect(shape.chars).toBe(0);
    }
  });

  test("a fence that opens but never closes the document scores incomplete", () => {
    const shape = classifyCompletion(
      "```html\n<!DOCTYPE html>\n<html><body><h1>Tip",
    );
    expect(shape.isCompleteDoc).toBe(false);
    expect(shape.hasDoctype).toBe(true);
  });
});
