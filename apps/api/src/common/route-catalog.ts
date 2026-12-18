import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import type { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { ACCESS_KEY, type AccessRule } from './access';

export interface RouteInfo {
  method: string;
  path: string;
  handler: string;
  access: AccessRule | undefined;
}

/** Every HTTP route in the application with its declared access rule (§29.2). */
export function routeCatalog(discovery: DiscoveryService, scanner: MetadataScanner, reflector: Reflector, prefix = '/api/v1'): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const wrapper of discovery.getControllers()) {
    const instance = wrapper.instance as object | undefined;
    const metatype = wrapper.metatype as (new (...a: unknown[]) => unknown) | undefined;
    if (!instance || !metatype) continue;
    const base = String(Reflect.getMetadata(PATH_METADATA, metatype) ?? '');
    const proto = Object.getPrototypeOf(instance) as Record<string, unknown>;
    for (const name of scanner.getAllMethodNames(proto)) {
      const fn = proto[name] as (...a: unknown[]) => unknown;
      const path = Reflect.getMetadata(PATH_METADATA, fn) as string | undefined;
      if (path === undefined) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn) as RequestMethod];
      const full = `${prefix}/${[base, path].filter((s) => s && s !== '/').join('/')}`.replace(/\/+/g, '/').replace(/\/$/, '');
      routes.push({ method, path: full, handler: `${metatype.name}.${name}`, access: reflector.getAllAndOverride<AccessRule>(ACCESS_KEY, [fn, metatype]) });
    }
  }
  return routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}
