/**
 * The words of the ordinary window: pairing, audio, general. Portuguese is the source; English
 * mirrors it key by key (the compiler refuses a missing or extra key). `words.ts` joins both
 * catalogs, so every word is still asked for the same way.
 */

export const ptSettings = {
  // The result of "Testar", one line per outcome. `check.<CODE>` says what happened.
  "check.OK": "Tudo certo: este Mac pode ligar para o seu Ravi.",
  "check.BAD_ADDRESS": "Esse endereço não é válido.",
  "check.SERVER_UNREACHABLE": "Ninguém respondeu nesse endereço.",
  "check.NOT_RAVI": "Há um servidor nesse endereço, mas não é um Ravi.",
  "check.INSECURE_ADDRESS": "Esse endereço usa http para outra máquina: a chave passaria pela rede sem proteção.",
  "check.NO_KEY": "Falta a chave deste Mac.",
  "check.KEY_EXPIRED": "Essa chave venceu. Chaves valem 30 dias.",
  "check.KEY_INVALID": "O Ravi não aceitou essa chave.",
  "check.NO_SESSIONS": "A chave vale, mas não libera nenhuma sessão.",
  "check.LIVE_NOT_READY": "A chave vale, mas a voz ao vivo não está configurada no servidor.",
  "check.UNKNOWN": "O teste não terminou. Tente de novo.",
} as const;

export const enSettings: Record<keyof typeof ptSettings, string> = {
  "check.OK": "All good: this Mac can call your Ravi.",
  "check.BAD_ADDRESS": "That address is not valid.",
  "check.SERVER_UNREACHABLE": "Nothing answered at that address.",
  "check.NOT_RAVI": "There is a server at that address, but it is not a Ravi.",
  "check.INSECURE_ADDRESS": "That address uses http to another machine: the key would cross the network unprotected.",
  "check.NO_KEY": "This Mac's key is missing.",
  "check.KEY_EXPIRED": "That key expired. Keys last 30 days.",
  "check.KEY_INVALID": "Ravi did not accept that key.",
  "check.NO_SESSIONS": "The key works, but it allows no session.",
  "check.LIVE_NOT_READY": "The key works, but live voice is not set up on the server.",
  "check.UNKNOWN": "The test did not finish. Try again.",
};
