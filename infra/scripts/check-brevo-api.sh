#!/usr/bin/env bash
# check-brevo-api.sh: test of the Brevo API key of worker.env from a server, before the worker starts
# (specs/01-fondamenta.md, FON-T07b, plan notes, «infra/scripts/check-brevo-api.sh» and «File di ambiente dei server»;
# FON-T10, note (15): a key has per-resource permissions, and Brevo refuses the calls from IP addresses that the
# account does not know).
#
# It runs one fixed JavaScript program (PROGRAM, below) once, with node, in a one-off container of the worker service
# started without its dependencies (postgres may be stopped):
#   "$DC" run --rm --no-deps -T worker node -e "$PROGRAM"
# The container has the variables of worker.env, as the worker has, and reaches Brevo over the IPv4 of the server (the
# internal Compose network has no IPv6, infra/compose.yml), as the worker does. The program makes one request with
# EMAIL_API_KEY and prints one token; no email can leave.
#
# It is installed on both servers with infra/ (/srv/app/infra/scripts/) and runs there. Claude launches it with
# "ssh test bash /srv/app/infra/scripts/check-brevo-api.sh" (on prod only after the user confirms the command). DC is
# the Compose wrapper, /srv/app/dc when unset or empty; the unit test (tests/unit/infra/check-brevo-api.test.ts)
# points it to a fake, and runs the program with a fake fetch.
#
# [VERIFICA] (test phase of FON-T07b, 26/11/2026): which request, without sending, tells a key that can send apart
# from an IP not authorised, an invalid key and a key without the permission of the transactional emails.
# - The permission of a key is per resource. Its levels are known only from search summaries of the Brevo help centre
#   («About API key permissions»), because help.brevo.com refuses automated reads: None, Read, Read/write or All (the
#   summaries disagree). Sending needs a level that includes writing. The primary evidence is FON-T10, B1
#   (docs/verifiche/fon-t10-esito.md; note (15) in 01): a key without the permission got 403 permission_denied, «api
#   key is not authorized for resource "transactional.email"». The OAuth scopes split the same resource the same way:
#   transactional.email:read authorises GET, transactional.email:write POST, PUT, PATCH and DELETE on the same paths,
#   and write does not imply read (developers.brevo.com/docs/oauth-scopes).
# - So a GET under /v3/smtp/ (statistics, templates, blocked contacts, emails) answers 200 to a key that can only read,
#   which then fails at the first email. GET /v3/account (the key test of developers.brevo.com/docs/
#   api-key-authentication) proves key and IP only, and a restricted key may not reach the account. The sandbox header
#   X-Sib-Sandbox: drop (developers.brevo.com/docs/using-sandbox-mode) validates a send without delivering it, but
#   needs a complete email (sender, recipient, content): if the header were ignored, the email would leave.
# - Chosen request: the send of the worker (src/server/email/brevo.ts), POST https://api.brevo.com/v3/smtp/email, with
#   the body {}: no recipient, sender, subject or content, so nothing can be sent. Brevo answers 400 missing_parameter
#   (a required parameter is missing, developers.brevo.com/docs/how-it-works; invalid_parameter is accepted as well)
#   when key, IP and permission have passed; the evidence for the answer to {} is GitHub sendinblue/APIv3-php-library#70
#   (400 missing_parameter, «No input in body»). It answers 401 unauthorized to an unknown key («Key not found») and to
#   an IP that the account does not know («We have detected you are using an unrecognised IP address …», FON-T10, B1;
#   «IP not authorized», wpmailsmtp.com; «not verified» when Brevo has emailed the account owner to verify an unknown
#   IP), and 403 permission_denied to a key without the permission (FON-T10, B1, above).
# - Assumption, not documented by Brevo: key, IP and permission are checked before the body. It agrees with the
#   documentation (requests from IP addresses not authorised are blocked «even if the API key is valid» and rejected
#   «immediately», developers.brevo.com/docs/ip-security; the permission names a resource, not a parameter, and the
#   OAuth scopes are decided by method and path), but if the body came first, every answer would be 400 and the check
#   would say «riuscito» with a wrong IP or permission. It is proved once, on the test server, as the checklist says
#   (docs/verifiche/fon-t07b.md): the first run comes before the IP addresses of the test server are authorised, and
#   must print the ip-non-autorizzato line; then the user authorises them, and the second run must print «riuscito».
#   In FON-T10 the 403 permission_denied came before the 401 refusal of the unknown IP, so from an IP not authorised
#   the ip-non-autorizzato answer proves the permission to send as well. If the first run says «riuscito», the check
#   is not valid and the work stops.
#
# The program prints exactly one line, a token (never the key, the answer of Brevo, its message or an error message):
#   ok                  400 missing_parameter or invalid_parameter: key, IP and permission accepted
#   ip-non-autorizzato  401 whose message names an IP as a word (IP, IPs, IPv4 or IPv6, any case: «unrecognised IP
#                       address», «IP not authorized», «IPv6 not authorised», «IP address») or says «not verified»; not
#                       ip inside a word (zip, recipient, ipsum)
#   chiave-non-valida   any other 401 («Key not found», «API Key is not enabled», …)
#   permesso-mancante   403 permission_denied
#   inattesa-NNN        any other answer, NNN being its HTTP status (a 201 or 202 too: never expected)
#   rete                no answer: DNS, connection, TLS, nothing within 10 seconds, or a body that does not arrive
#                       whole (the connection closes, the time runs out or the request is aborted while it arrives):
#                       reading the body only decodes it, never parses it, so any failure there is one of transport
#   chiave-assente      EMAIL_API_KEY missing, empty, a placeholder (placeholder…) or with CAMBIA: no request
# A body that arrives whole but is not a JSON object leaves the status alone to decide (a 401 is then
# chiave-non-valida, a 400 inattesa-400).
# Output, on stdout only: one fixed line «riuscito: …» (token ok) or «fallito: …» (the other tokens, an answer that is
# not recognised, an exit status of Compose other than 0). Nothing else is ever printed, on stdout or stderr: the
# stderr of Compose and of node goes straight to /dev/null, and the script writes no file.
# Exit status: 0 key accepted, 1 any other result, 130 interrupted.

set +x +v
set -u -o pipefail
umask 077
# Only the fixed lines below reach the caller: the shell's own messages (a missing "$DC", a null byte in the captured
# output) are dropped as well.
exec 2>/dev/null
# Byte-wise matching: [0-9] stands for ASCII digits only.
export LC_ALL=C

DC="${DC:-/srv/app/dc}"
INATTESA_RE='^inattesa-([0-9]{3})$'

trap 'exit 130' INT TERM

# The program, run by node -e (CommonJS, Node 24: global fetch, AbortSignal.timeout). The token is decided once:
# should node exit with the request still pending, that is no answer too («rete»); an error of the program itself
# prints nothing and ends with 1.
IFS= read -r -d '' PROGRAM <<'JS' || true
'use strict';
const SEND_URL = 'https://api.brevo.com/v3/smtp/email';
const TIMEOUT_MS = 10000;
// IP, IPs, IPv4 or IPv6 as a word, in any case (not the ip inside zip, recipient or ipsum), or not verified.
const IP_MESSAGE = /\bIP(?:s|v4|v6)?\b|not verified/i;

let decided = false;
const decide = (token) => {
  if (decided) return;
  decided = true;
  process.stdout.write(token + '\n');
};
process.on('exit', () => decide('rete'));

const check = async () => {
  const key = process.env.EMAIL_API_KEY;
  if (key === undefined || key === '' || key.startsWith('placeholder') || key.includes('CAMBIA')) {
    return 'chiave-assente';
  }
  let response;
  try {
    response = await fetch(SEND_URL, {
      method: 'POST',
      headers: { 'api-key': key, accept: 'application/json', 'content-type': 'application/json' },
      body: '{}',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return 'rete';
  }
  const status = response.status;
  let text;
  try {
    text = await response.text();
  } catch {
    // The body did not arrive whole: the connection closed («terminated»), or the time ran out or the request was
    // aborted while it was arriving. text() only decodes, never parses, so any failure here is one of transport: no
    // answer.
    return 'rete';
  }
  let code = '';
  let message = '';
  try {
    const body = JSON.parse(text);
    if (typeof body.code === 'string') code = body.code;
    if (typeof body.message === 'string') message = body.message;
  } catch {
    // A body that is not a JSON object: the status alone decides.
  }
  if (status === 400 && (code === 'missing_parameter' || code === 'invalid_parameter')) return 'ok';
  if (status === 401) return IP_MESSAGE.test(message) ? 'ip-non-autorizzato' : 'chiave-non-valida';
  if (status === 403 && code === 'permission_denied') return 'permesso-mancante';
  return 'inattesa-' + String(status).padStart(3, '0');
};

check().then(decide, () => {
  decided = true;
  process.exitCode = 1;
});
JS

# stdin from /dev/null: the one-off container reads nothing, and nothing of the ssh session is consumed. stderr to
# /dev/null as well: the errors of Compose and of node are dropped, never kept in a file.
answer="$("$DC" run --rm --no-deps -T worker node -e "$PROGRAM" 2>/dev/null </dev/null)"
status=$?

if [ "$status" -ne 0 ]; then
  echo "fallito: docker compose terminato con codice $status"
  exit 1
fi

first_line="${answer%%$'\n'*}"
case "$first_line" in
  ok)
    echo 'riuscito: Brevo accetta la chiave di worker.env da questo server (IP autorizzato, permesso delle email transazionali)'
    exit 0
    ;;
  ip-non-autorizzato)
    echo "fallito: Brevo rifiuta l'IP di questo server (401): aggiungere l'IPv4 e l'IPv6 del server in «Security» → «Authorised IPs»"
    exit 1
    ;;
  chiave-non-valida)
    echo 'fallito: Brevo non riconosce la chiave EMAIL_API_KEY di worker.env (401): ricopiarla intera, oppure crearne una nuova per questo server'
    exit 1
    ;;
  permesso-mancante)
    echo 'fallito: la chiave EMAIL_API_KEY di worker.env non può inviare (403): la chiave deve avere il permesso delle email transazionali, non solo la lettura'
    exit 1
    ;;
  chiave-assente)
    echo 'fallito: EMAIL_API_KEY manca in worker.env o è un segnaposto: nessuna richiesta a Brevo'
    exit 1
    ;;
  rete)
    echo 'fallito: Brevo non raggiungibile dal container del worker (rete, DNS o nessuna risposta entro 10 secondi)'
    exit 1
    ;;
esac
if [[ $first_line =~ $INATTESA_RE ]]; then
  echo "fallito: risposta inattesa di Brevo, codice ${BASH_REMATCH[1]}"
  exit 1
fi
echo 'fallito: risposta non riconosciuta'
exit 1
