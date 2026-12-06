// Il registro dei moduli (04 §Manifest e MOD-001; MOD-T01, nota (2) del piano): tutti i manifest di
// src/modules/<code>/manifest.ts, nell'ordine di 04 §Manifest. src/migrate.ts lo copia nella tabella `modules` a ogni
// esecuzione (syncModules): un modulo tolto da qui resta nella tabella, marcato `retired`.
import { manifest as cassa } from './cassa/manifest';
import { manifest as fatture } from './fatture/manifest';
import { manifest as fiscale } from './fiscale/manifest';
import { manifest as magazzino } from './magazzino/manifest';
import { manifest as operatoriExtra } from './operatori_extra/manifest';
import { manifest as report } from './report/manifest';
import { manifest as sito } from './sito/manifest';
import { manifest as sospesi } from './sospesi/manifest';
import type { ModuleManifest } from './types';
import { manifest as vetrina } from './vetrina/manifest';
import { manifest as whatsapp } from './whatsapp/manifest';

export const MODULES: readonly ModuleManifest[] = [
  cassa,
  sospesi,
  magazzino,
  whatsapp,
  report,
  sito,
  vetrina,
  fatture,
  operatoriExtra,
  fiscale,
];
