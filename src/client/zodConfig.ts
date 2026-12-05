import { z } from "zod";

// zod's JIT probes `new Function`, which the CSP (no 'unsafe-eval') reports as a violation.
// Must run before any schema module is evaluated, hence a module of its own imported first.
z.config({ jitless: true });
