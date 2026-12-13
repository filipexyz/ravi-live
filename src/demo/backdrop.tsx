/**
 * What lies behind the panel on the drawn desktop: a sheet of dense small text and a terminal.
 * Only the words; each page sets them in its own boxes.
 */

export function SheetText() {
  return (
    <>
      <b>Contrato de prestação de serviços · Convit</b>
      <p>
        Cláusula 4ª. Os serviços serão prestados de segunda a sexta, das 9h às 18h, e as horas excedentes serão apuradas
        no dia 10 do mês seguinte ao da prestação, com base na média dos doze meses anteriores.
      </p>
      <p>
        Cláusula 5ª. As notas fiscais serão emitidas todo dia 1º e enviadas à contratante até as 18h do mesmo dia;
        atrasos na emissão não contam para o prazo da cláusula 7ª, parágrafo único.
      </p>
      <p>
        Cláusula 6ª. A contratada responde pela guarda dos dados recebidos e não os repassa a terceiros sem pedido
        escrito, salvo ordem judicial, antes do início do trabalho ou depois do seu fim.
      </p>
      <p>
        Cláusula 7ª. O pagamento será feito em até dez dias corridos do recebimento da nota, por transferência para a
        conta indicada no anexo II deste contrato.
      </p>
    </>
  );
}

export function TermText() {
  return (
    <>
      <span class="dim">luis@estudio automacoes % </span>./testar agenda{"\n"}
      <span class="ok">✓</span> agenda &gt; lista a semana [2.1ms]{"\n"}
      <span class="ok">✓</span> agenda &gt; junta duplicados [0.8ms]{"\n"}
      <span class="ok">✓</span> agenda &gt; respeita o fuso [1.4ms]{"\n"}
      {"\n"} 3 pass{"\n"} 0 fail{"\n"} Ran 3 tests across 1 file. [48ms]{"\n"}
      {"\n"}
      <span class="dim">luis@estudio automacoes % </span>git status --short{"\n"} M src/agenda/semana.ts{"\n"} M
      src/agenda/semana.test.ts{"\n"}?? notas/quinta.md{"\n"}
      {"\n"}
      <span class="dim">luis@estudio automacoes % </span>git log --oneline -4{"\n"}9f3a1c2 agenda: junta eventos
      duplicados{"\n"}71be0d4 agenda: fuso de São Paulo{"\n"}c04e77a notas da reunião de quinta{"\n"}2a9d5f0 contrato v3
      da Convit{"\n"}
      {"\n"}
      <span class="dim">luis@estudio automacoes % </span>▍
    </>
  );
}
