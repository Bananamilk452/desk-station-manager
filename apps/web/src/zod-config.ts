import { z } from "zod";

// CSP(script-src 'self')에서 eval을 쓰지 않도록 zod의 JIT를 끈다. 다른 모듈보다 먼저 import해야 한다.
z.config({ jitless: true });
