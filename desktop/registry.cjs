'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REGISTRY_DIR = path.join(__dirname, 'registry');

function readJson(directory, name) {
  return JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
}

function loadRegistry({ registryDir = REGISTRY_DIR } = {}) {
  const environment = readJson(registryDir, 'environment.json');
  const resourceIndex = readJson(registryDir, 'resources.json');
  if (!environment || environment.schema !== 'assosar.environment/1') {
    throw new Error('environment.json 的 schema 不是 assosar.environment/1');
  }
  if (!resourceIndex || resourceIndex.schema !== 'assosar.resource-index/1') {
    throw new Error('resources.json 的 schema 不是 assosar.resource-index/1');
  }
  const resources = Array.isArray(resourceIndex.resources) ? resourceIndex.resources : [];
  const capabilities = new Map();
  for (const capability of environment.capabilities || []) {
    if (!capability?.id || capabilities.has(capability.id)) throw new Error(`capability 定义无效或重复：${capability?.id}`);
    capabilities.set(capability.id, capability);
  }
  const services = new Map();
  const allowedOrigins = new Set();
  for (const service of environment.services || []) {
    if (!service?.id || services.has(service.id)) throw new Error(`service 定义无效或重复：${service?.id}`);
    services.set(service.id, service);
    for (const origin of service.allowedOrigins || []) allowedOrigins.add(origin);
  }
  const resourceMap = new Map();
  for (const resource of resources) {
    if (!resource?.id || resourceMap.has(resource.id)) throw new Error(`resource 定义无效或重复：${resource?.id}`);
    resourceMap.set(resource.id, resource);
    for (const capability of resource.capabilities || []) {
      if (!capabilities.has(capability)) throw new Error(`resource ${resource.id} 引用了未定义的能力：${capability}`);
    }
  }
  const apiResource = resources.find(resource => resource.kind === 'api-registry' && typeof resource.manifest === 'string');
  const apiManifest = apiResource ? readJson(registryDir, apiResource.manifest) : null;
  const operations = Array.isArray(apiManifest?.operations) ? apiManifest.operations : [];
  const operationsById = new Map();
  const operationsByAlias = new Map();
  for (const operation of operations) {
    if (!operation?.id || operationsById.has(operation.id)) throw new Error(`API 操作定义无效或重复：${operation?.id}`);
    if (!['GET', 'POST'].includes(operation.method)) throw new Error(`API 操作 ${operation.id} 使用了未支持的 method：${operation.method}`);
    if (typeof operation.path !== 'string' || !operation.path.startsWith('/')) throw new Error(`API 操作 ${operation.id} 的 path 无效`);
    if (!capabilities.has(operation.capability)) throw new Error(`API 操作 ${operation.id} 引用了未定义的能力：${operation.capability}`);
    let origin;
    try {
      origin = new URL(operation.baseUrl).origin;
    } catch {
      throw new Error(`API 操作 ${operation.id} 的 baseUrl 无效`);
    }
    if (!allowedOrigins.has(origin)) throw new Error(`API 操作 ${operation.id} 的 baseUrl 不在允许的 origin 中：${origin}`);
    operationsById.set(operation.id, operation);
    operationsByAlias.set(operation.id, operation);
    for (const alias of operation.aliases || []) {
      if (operationsByAlias.has(alias)) throw new Error(`API 操作别名重复：${alias}`);
      operationsByAlias.set(alias, operation);
    }
  }
  return Object.freeze({
    registryDir,
    environment,
    resourceIndex,
    resources,
    apiManifest,
    operations,
    service: id => services.get(id) || null,
    capability: id => capabilities.get(id) || null,
    hasCapability: id => capabilities.get(id)?.enabled === true,
    resource: id => resourceMap.get(id) || null,
    findOperation: idOrAlias => operationsByAlias.get(String(idOrAlias)) || null,
    listOperations: () => operations.slice(),
    capabilities: () => [...capabilities.values()],
    services: () => [...services.values()]
  });
}

module.exports = { REGISTRY_DIR, loadRegistry };
