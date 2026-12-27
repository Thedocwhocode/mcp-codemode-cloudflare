// Resolvido no build (ver src/config/load.ts). O conteúdo é validado em tempo de carga, por isso `unknown`.
declare module 'infra-config' {
  const value: unknown;
  export default value;
}
