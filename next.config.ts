import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Immagine Docker con il solo server necessario (FON-T06).
  output: 'standalone',
  // `next dev` non scrive AGENTS.md: istruzioni per gli agenti che nessun hook controlla (FON-T01).
  agentRules: false,
  experimental: {
    // forbidden() per il 403 di pagine e azioni server del gestionale (03 ACC-010; ACC-T05, nota (7)(e) del piano).
    authInterrupts: true,
  },
};

export default nextConfig;
