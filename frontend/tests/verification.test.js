import test from "node:test";
import assert from "node:assert/strict";
import { entryFlow, deadlines, remaining, displayTime } from "../src/lib/verification.js";

test("Los enlaces solo seleccionan el formulario y no aceptan parámetros", () => {
  assert.equal(entryFlow("#invitacion"), "employee");
  assert.equal(entryFlow("#recuperacion"), "reset");
  for (const hash of ["", "#invitacion?code=123456", "#recuperacion/extra", "#otro", "#campaign=proveedor"]) {
    assert.equal(entryFlow(hash), "login");
  }
});

test("El reloj se recalcula al volver a la pestaña y nunca resta por debajo de cero", () => {
  const start = Date.UTC(2026, 11, 25, 23, 57);
  const clock = deadlines({expires_in_seconds: 599, cooldown_seconds: 60}, start);
  assert.equal(displayTime(remaining(clock.expires, start)), "9:59");
  assert.equal(remaining(clock.resend, start + 59999), 1);
  assert.equal(remaining(clock.resend, start + 60000), 0);
  assert.equal(remaining(clock.expires, start + 598999), 1);
  assert.equal(remaining(clock.expires, start + 599000), 0);
  assert.equal(remaining(clock.expires, start + 1800000), 0);
});

test("Reenvío, versión anterior de la API y límites recibidos", () => {
  assert.deepEqual(deadlines({}, 0), {expires: 600000, resend: 60000});
  const sent = deadlines({expires_in_seconds: 120, cooldown_seconds: 75}, 1000);
  assert.equal(sent.resend, 76000);
  assert.equal(sent.expires, 121000);
  assert.equal(deadlines({expires_in_seconds:0}, 12).expires, 12);
});
