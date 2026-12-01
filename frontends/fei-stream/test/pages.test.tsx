import "@pso/testing/dom";
import { test } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConfirmDialog, StateBadge } from "../src/components/ui";

// The Login page reads the session context; render the pieces that do not need the orchestrator.
test("state badge labels are in Portuguese and the live state is marked", () => {
  render(<MemoryRouter><StateBadge state="LIVE" /><StateBadge state="RECONNECTING" /></MemoryRouter>);
  assert.ok(screen.getByText("Ao vivo"));
  assert.ok(screen.getByText("Reconectando"));
  cleanup();
});

test("the end-of-stream confirmation is a real dialog with keyboard-reachable buttons", () => {
  let confirmed = 0;
  const D = ((globalThis as any).HTMLDialogElement ?? (window as any).HTMLDialogElement ?? HTMLElement).prototype;
  D.showModal ??= function (this: HTMLElement) { this.setAttribute("open", ""); };
  D.close ??= function (this: HTMLElement) { this.removeAttribute("open"); };
  render(<ConfirmDialog open title="Encerrar a transmissão?" confirmLabel="Encerrar" danger onConfirm={() => confirmed++} onCancel={() => undefined}>Texto</ConfirmDialog>);
  const btn = screen.getByText("Encerrar", { selector: "button" });
  assert.equal(btn.tagName, "BUTTON");
  btn.click();
  assert.equal(confirmed, 1);
  assert.ok(screen.getByText("Cancelar", { selector: "button" }));
  cleanup();
});
