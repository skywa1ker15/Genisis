// Cloudflare Pages Function: every /api/* request is handled by the GENESIS API.
import { handleApi, type Env } from '../../apps/api/src/handler';

export const onRequest: PagesFunction<Env> = (context) => handleApi(context.request, context.env);
