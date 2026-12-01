/**
 * What a window of the app shows when it was opened outside the app. It never falls back to a
 * demo: a screen that looks like a call and is not one would be worse than this.
 */
export function NoShell() {
  return (
    <main data-panel data-no-shell style={{ font: "13px/1.5 system-ui", padding: "24px", maxWidth: "420px" }}>
      <p style={{ fontWeight: 600 }}>Ravi Live só funciona dentro do app.</p>
      <p>Esta janela foi aberta fora dele e não tem como falar com o seu Ravi. Abra o Ravi Live pela barra de menus.</p>
      <p lang="en" style={{ opacity: 0.7, marginTop: "8px" }}>
        Ravi Live only works inside the app. This window was opened outside it.
      </p>
    </main>
  );
}
