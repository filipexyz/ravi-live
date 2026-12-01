import { describe, expect, it } from "vitest";
import { cleanApprovalText } from "../../src/core/approval-text.js";

describe("cleanApprovalText", () => {
  it("removes the chat header and the react-to-approve footer", () => {
    const raw =
      "📋 *Permissão solicitada*\n\nEnviar mensagem no WhatsApp para Marina Duarte: 'Confirmado, quinta às 15h na sala 2.'\n\n_Reaja com 👍 ou ❤️ pra aprovar, ou responda pra rejeitar._";
    expect(cleanApprovalText(raw)).toEqual({
      title: "Permissão solicitada",
      text: "Enviar mensagem no WhatsApp para Marina Duarte: 'Confirmado, quinta às 15h na sala 2.'",
    });
  });

  it("keeps who asked when the request was delegated", () => {
    const raw =
      "📋 *Plano pendente* (de _dev_)\n\n1. Rodar a migração\n2. Reiniciar o worker\n\n_Reaja com 👍 pra aprovar._";
    const clean = cleanApprovalText(raw);
    expect(clean.title).toBe("Plano pendente");
    expect(clean.from).toBe("dev");
    expect(clean.text).toBe("1. Rodar a migração\n2. Reiniciar o worker");
  });

  it("leaves a request with no framing alone", () => {
    expect(cleanApprovalText("Rodar `rm -rf build` em ~/Dev/app")).toEqual({
      title: "",
      text: "Rodar `rm -rf build` em ~/Dev/app",
    });
  });

  it("never rewrites the request: globs, underscores and emphasis stay as written", () => {
    const body = "Bash: ls *foo* && rm _tmp_ *.log\nem *Documentos/Convit* (2 * 3 arquivos)";
    const raw = `📋 *Permissão solicitada*\n\n${body}\n\n_Reaja com 👍 ou ❤️ pra aprovar, ou responda pra rejeitar._`;
    expect(cleanApprovalText(raw).text).toBe(body);
  });

  it("keeps a request that itself ends with an italic line", () => {
    const raw = "📋 *Permissão solicitada*\n\nEnviar: _até amanhã_\n\n_Reaja com 👍 pra aprovar._";
    expect(cleanApprovalText(raw).text).toBe("Enviar: _até amanhã_");
  });

  it("survives empty and odd input", () => {
    expect(cleanApprovalText("").text).toBe("");
    expect(cleanApprovalText(undefined as unknown as string).text).toBe("");
  });
});
