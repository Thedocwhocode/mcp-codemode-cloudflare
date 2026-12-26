// Recusas fixas no código, independentes da tabela de política e da configuração: o que gera cobrança, troca
// credencial ou devolve segredo. Valem mesmo que alguém edite policy/classification.json ou o spec.
// A chave é "MÉTODO /path" com o path concreto (valores reais, com o prefixo do provedor).
const RULES: { re: RegExp; motivo: string }[] = [
  // Hostinger: só VPS e DNS; compra, reinstalação, senhas, chaves e identidade de rede ficam fora.
  { re: /^[A-Z]+ \/hostinger\/(?!api\/(vps|dns)\/)/, motivo: 'fora de VPS/DNS da Hostinger' },
  { re: /^POST \/hostinger\/api\/vps\/v1\/virtual-machines\/?$/, motivo: 'compra de VPS (cobrança)' },
  { re: /^[A-Z]+ \/hostinger\/api\/vps\/v1\/virtual-machines\/[^/]+\/(setup|recreate)$/, motivo: 'reinstalação/configuração inicial da VPS' },
  { re: /^[A-Z]+ \/hostinger\/.*(root-password|panel-password|post-install-scripts|public-keys|ssh-keys)/, motivo: 'credencial' },
  { re: /^(?!GET)[A-Z]+ \/hostinger\/api\/vps\/v1\/virtual-machines\/[^/]+\/(ptr|nameservers|hostname)/, motivo: 'identidade de rede da VPS' },
  // Cloudflare: tokens, segredos, cobrança, criação/remoção de zona e conta, GraphQL (escopo invisível no path).
  { re: /^[A-Z]+ \/cf\/(.*\/)?graphql/, motivo: 'GraphQL não tem escopo verificável' },
  { re: /^[A-Z]+ \/cf\/.*\/token$/, motivo: 'devolve credencial' },
  { re: /^[A-Z]+ \/cf\/accounts\/[^/]+\/cfd_tunnel\/[^/]+\/management\/?$/, motivo: 'devolve token de gestão do Tunnel' },
  { re: /^[A-Z]+ \/cf\/.*\/secrets(\/|$|-bulk)/, motivo: 'segredos de Worker' },
  { re: /^(?!GET [^ ]*\/verify$)[A-Z]+ \/cf\/user\/tokens/, motivo: 'tokens de API' },
  { re: /^[A-Z]+ \/cf\/.*(rate_plan|subscription|billing)/, motivo: 'cobrança' },
  { re: /^POST \/cf\/zones\/?$/, motivo: 'criação de zona (cobrança)' },
  { re: /^(DELETE|PATCH) \/cf\/zones\/[^/]+\/?$/, motivo: 'remoção ou troca de plano da zona' },
  { re: /^(POST \/cf\/accounts\/?$|DELETE \/cf\/accounts\/[^/]+\/?$)/, motivo: 'criação/remoção de conta' },
  { re: /^[A-Z]+ \/cf\/accounts\/[^/]+\/move$/, motivo: 'mover conta' },
];

/** Motivo da recusa, ou null se a operação pode seguir para a política. */
export function denyReason(method: string, path: string): string | null {
  const key = `${method.toUpperCase()} ${path}`;
  return RULES.find((r) => r.re.test(key))?.motivo ?? null;
}
