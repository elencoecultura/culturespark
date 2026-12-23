import { describe, expect, test } from "bun:test";
import { formatPauseEnd, isKudosPausedError, kudosPausedMessage, strikeOutcome } from "./kudos-pause";

describe("pausa no envio de elogios", () => {
  test("reescrever pra mesma pessoa conta uma vez só", () => {
    expect(strikeOutcome(["a", "a", "a", "a", "a", "a"]).kind).toBe("ok");
  });

  test("avisa na 3ª e na 4ª pessoa e pausa na 5ª", () => {
    expect(strikeOutcome(["a", "b"]).kind).toBe("ok");
    expect(strikeOutcome(["a", "b", "c"])).toMatchObject({ kind: "warn", message: expect.stringContaining("mais 2 elogios assim") });
    expect(strikeOutcome(["a", "b", "c", "d"])).toMatchObject({ kind: "warn", message: expect.stringContaining("mais 1 elogio assim") });
    expect(strikeOutcome(["a", "b", "c", "d", "e"]).kind).toBe("pause");
  });

  test("mensagem mostra a data no horário de Brasília e é reconhecida pela tela", () => {
    const until = "2026-12-25T18:30:00.000Z";
    expect(formatPauseEnd(until)).toBe("25/12 às 15:30");
    expect(isKudosPausedError(new Error(kudosPausedMessage(until)))).toBe(true);
    expect(isKudosPausedError(new Error("outra coisa"))).toBe(false);
  });
});
