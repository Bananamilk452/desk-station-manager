// Vite가 처리하는 import
declare module "*?url" {
  const url: string;
  export default url;
}
declare module "*.css";
