import { describe, expect, it } from "vitest";
import { competenciaAnterior, totaisFolha } from "./folha.js";

describe("folha de pagamento", () => {
  it("líquido = proventos − descontos; FGTS só no custo da empresa", () => {
    const t = totaisFolha({ salario: 200000, horasExtras: 15000, valeTransporte: 22000, inss: 18000, impostoRenda: 5000, vale: 10000, fgts: 17200 });
    expect(t).toEqual({ proventos: 237000, descontos: 33000, liquido: 204000, custoEmpresa: 254200 });
  });
  it("sem valores dá zero", () => expect(totaisFolha({})).toEqual({ proventos: 0, descontos: 0, liquido: 0, custoEmpresa: 0 }));
  it("mês anterior, virando o ano", () => {
    expect(competenciaAnterior("2027-01")).toBe("2026-12");
    expect(competenciaAnterior("2026-12")).toBe("2026-11");
  });
});
