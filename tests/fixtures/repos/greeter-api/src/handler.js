import { greeting } from './messages.js';

export function handle(path, query = {}) {
  if (path === '/greet') {
    return { status: 200, body: greeting(query.name ?? 'world') };
  }
  return { status: 404, body: 'Not found' };
}
