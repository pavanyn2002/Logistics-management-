import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { WEBHOOK_EVENTS } from '../domain/webhooks';
import { PlatformHubsController } from './hubs';
import { PlatformOpenApiController, platformOpenApi } from './platform-openapi';
import { PlatformOrdersController } from './platform';
import { PlatformSlotsController } from './slots';
import { PlatformCodController } from './cod';
import { PlatformReportsController } from './delivery-reports';
import { PlatformWebhooksController } from './webhooks';

type Ctor = new (...args: never[]) => object;

/** Every route of a controller as "get /platform/orders/{ref}". */
function routesOf(controller: Ctor): string[] {
  const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
  const proto = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && typeof proto[name] === 'function' && Reflect.hasMetadata(METHOD_METADATA, proto[name] as object))
    .map((name) => {
      const fn = proto[name] as object;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn) as number].toLowerCase();
      const sub = String(Reflect.getMetadata(PATH_METADATA, fn) ?? '');
      const path = `/${[base, sub].filter((p) => p && p !== '/').join('/')}`.replace(/:([A-Za-z]+)/g, '{$1}');
      return `${method} ${path}`;
    });
}

describe('the platform API document (OpenAPI)', () => {
  const doc = platformOpenApi() as { openapi: string; paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, { example?: unknown }> }> }>>; webhooks: Record<string, unknown> };

  it('lists exactly the routes the platform controllers serve', () => {
    const served = [PlatformOrdersController, PlatformHubsController, PlatformSlotsController, PlatformOpenApiController, PlatformCodController, PlatformReportsController, PlatformWebhooksController].flatMap((c) => routesOf(c as unknown as Ctor)).sort();
    const documented = Object.entries(doc.paths).flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m} ${path}`)).sort();
    expect(documented).toEqual(served);
    expect(doc.openapi).toBe('3.1.0');
  });

  it('gives every JSON answer that succeeds an example', () => {
    for (const [path, ops] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(ops)) {
        const ok = Object.entries(op.responses).filter(([status]) => status.startsWith('2'));
        expect([path, method, ok.length > 0]).toEqual([path, method, true]);
        for (const [status, r] of ok) {
          const body = r.content?.['application/json'];
          if (body) expect([path, method, status, body.example !== undefined]).toEqual([path, method, status, true]);
        }
      }
    }
  });

  it('describes every webhook event with an example', () => {
    expect(Object.keys(doc.webhooks).sort()).toEqual([...WEBHOOK_EVENTS].sort());
    const created = doc.webhooks['order.created'] as { post: { requestBody: { content: { 'application/json': { example: { type: string; data: { order: { status: string } } } } } } } };
    expect(created.post.requestBody.content['application/json'].example).toMatchObject({ type: 'order.created', data: { order: { status: 'OPEN' } } });
  });
});
