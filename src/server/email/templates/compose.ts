// Parti comuni dei modelli di ACC-T04 (03 ACC-004, ACC-005, ACC-013), accanto a quelle di layout.ts: data e ora nel
// fuso di Roma, nella forma di factor-changes.ts («il 30/11/2026 alle 13:00», qualunque sia il fuso del processo: la CI
// gira in UTC), e l'email composta da paragrafi, ciascuno con un link facoltativo in fondo. Nel testo semplice il link
// è scritto per intero, senza punteggiatura dopo; nell'HTML testo e link passano da escapeHtml, così un valore (un
// dispositivo, un link) non diventa mai codice.
import { escapeHtml, htmlDocument, paragraph } from './layout';

const DATE = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const TIME = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });

/** «il 30/11/2026 alle 13:00», nel fuso di Roma; `at` è la data ISO dei dati dell'email. */
export function when(at: string): string {
  const date = new Date(at);
  return `il ${DATE.format(date)} alle ${TIME.format(date)}`;
}

/** Un paragrafo dell'email: solo testo, oppure un link, preceduto dal suo testo se c'è. */
export type Paragraph = string | { text?: string; url: string };

/** Oggetto, testo semplice (paragrafi separati da una riga vuota) e HTML, dagli stessi paragrafi. */
export function composeEmail(subject: string, paragraphs: readonly Paragraph[]) {
  return {
    subject,
    text: paragraphs.map(plainParagraph).join('\n\n'),
    html: htmlDocument(subject, paragraphs.map(htmlParagraph).join('\n')),
  };
}

function plainParagraph(part: Paragraph): string {
  if (typeof part === 'string') return part;
  return part.text === undefined ? part.url : `${part.text} ${part.url}`;
}

function htmlParagraph(part: Paragraph): string {
  if (typeof part === 'string') return paragraph(part);
  const link = `<a href="${escapeHtml(part.url)}">${escapeHtml(part.url)}</a>`;
  return part.text === undefined ? `<p>${link}</p>` : `<p>${escapeHtml(part.text)} ${link}</p>`;
}
