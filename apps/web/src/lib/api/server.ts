import 'server-only';

import { ApiClient } from './client';
import { getServerApiBaseUrl } from './config';

export function createServerApiClient(): ApiClient {
  return new ApiClient({ baseUrl: getServerApiBaseUrl() });
}
