/// <reference types="vite/client" /> // Vite 型別

interface ImportMetaEnv {
  readonly GEMINI_API_KEY?: string; // 僅型別提示；實際由 Vite define 注入 process.env
  /** 設為 true 時改走後端 /api/gemini/*，打包不帶金鑰 */
  readonly VITE_GEMINI_USE_PROXY?: string;
  /** 選填；代理完整原點，例 https://api.example.com；空則用相對 /api */
  readonly VITE_GEMINI_PROXY_URL?: string;
  /** 選填；與伺服器 GEMINI_PROXY_SECRET 相同時才允許打代理（防濫用） */
  readonly VITE_GEMINI_PROXY_SECRET?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv; // meta.env
}

declare namespace NodeJS {
  interface ProcessEnv {
    GEMINI_API_KEY?: string; // 打包進前端的金鑰（僅本機／勿公開部署）
    GEMINI_OCR_MODEL?: string; // 可選模型 id
  }
}
