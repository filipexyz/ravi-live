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

  it("reads an agent's id whatever it is made of, and still removes the footer", () => {
    const footer = "_Reaja com 👍 ou ❤️ pra aprovar, ou responda pra rejeitar._";
    for (const agent of ["dev_ops", "_x_", "time (ops)", "a)b", "x".repeat(100)]) {
      const raw = `📋 *Plano pendente* (de _${agent}_)\n\n1. Rodar a migração\n2. Reiniciar o worker\n\n${footer}`;
      expect(cleanApprovalText(raw)).toEqual({
        title: "Plano pendente",
        text: "1. Rodar a migração\n2. Reiniciar o worker",
        from: agent,
      });
    }
  });

  it("takes who asked only from the header's own line", () => {
    // A request that opens with a bracket of its own: it is part of what is being agreed to.
    const raw = "📋 *Permissão solicitada*\n\n(de _backup_)\nrsync -a /srv /mnt\n\n_Reaja com 👍 pra aprovar._";
    expect(cleanApprovalText(raw)).toEqual({
      title: "Permissão solicitada",
      text: "(de _backup_)\nrsync -a /srv /mnt",
    });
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

  it("takes only the chat's own header for a header: a request that opens in bold is the request", () => {
    const raw = "*rm -rf ~/Documentos*\n\ne depois esvaziar a lixeira";
    expect(cleanApprovalText(raw)).toEqual({ title: "", text: raw });
  });

  it("removes the footer only from a request the chat wrapped", () => {
    // No header: nothing was wrapped, and the last line is part of what is being agreed to.
    const raw = "Enviar para o grupo:\n\n_Reaja com 👍 se puder vir na quinta_";
    expect(cleanApprovalText(raw).text).toBe(raw);
  });

  it("survives empty and odd input", () => {
    expect(cleanApprovalText("").text).toBe("");
    expect(cleanApprovalText(undefined as unknown as string).text).toBe("");
  });
});
