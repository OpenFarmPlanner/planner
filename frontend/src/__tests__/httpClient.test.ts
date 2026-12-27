/**
 * Tests for httpClient
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosAdapter } from 'axios';
import { API_REQUEST_TIMEOUT_MS } from '../api/requestTimeout';
import { computeBaseURL, computeProdApiPath, normalizeDevApiBaseURL, validateBaseURL } from '../api/httpClient';
import { registerGeometryChangeHandler } from '../components/hierarchy/geometryChange/geometryChangeBridge';

describe('httpClient', () => {
  describe('computeBaseURL', () => {
    it('should return PROD_API_PATH when in production with no VITE_API_BASE_URL', () => {
      const baseUrl = computeBaseURL(true, undefined);
      expect(baseUrl).toBe('/api');
    });

    it('should always return PROD_API_PATH in production regardless of VITE_API_BASE_URL', () => {
      const baseUrl = computeBaseURL(true, 'https://api.example.com');
      expect(baseUrl).toBe('/api');
    });

    it('should use base path prefix in production when app is hosted under subpath', () => {
      const baseUrl = computeBaseURL(true, undefined, '/openfarmplanner/');
      expect(baseUrl).toBe('/openfarmplanner/api');
    });

    it('should return VITE_API_BASE_URL in development when set on localhost', () => {
      const baseUrl = computeBaseURL(false, 'http://localhost:8000/api');
      expect(baseUrl).toBe('http://localhost:8000/api');
    });

    it('should map localhost API overrides to the LAN host in development', () => {
      const baseUrl = computeBaseURL(false, 'http://localhost:8000/api', '/', '192.168.178.125');
      expect(baseUrl).toBe('http://192.168.178.125:8000/api');
    });

    it('should map 127.0.0.1 API overrides to the LAN host in development', () => {
      const baseUrl = computeBaseURL(false, 'http://127.0.0.1:8000/api', '/', '192.168.178.125');
      expect(baseUrl).toBe('http://192.168.178.125:8000/api');
    });

    it('should return PROD_API_PATH in development when VITE_API_BASE_URL is not set', () => {
      const baseUrl = computeBaseURL(false, undefined);
      expect(baseUrl).toBe('/api');
    });

    it('should return PROD_API_PATH in development when VITE_API_BASE_URL is empty', () => {
      const baseUrl = computeBaseURL(false, '');
      expect(baseUrl).toBe('/api');
    });
  });

  describe('normalizeDevApiBaseURL', () => {
    it('should leave relative URLs unchanged', () => {
      expect(normalizeDevApiBaseURL('/api', '192.168.178.125')).toBe('/api');
    });

    it('should leave non-localhost absolute URLs unchanged', () => {
      expect(normalizeDevApiBaseURL('http://api.example.test/api', '192.168.178.125')).toBe('http://api.example.test/api');
    });
  });

  describe('computeProdApiPath', () => {
    it('should return /api for root base path', () => {
      expect(computeProdApiPath('/')).toBe('/api');
    });

    it('should return prefixed api path for subpath base', () => {
      expect(computeProdApiPath('/openfarmplanner/')).toBe('/openfarmplanner/api');
    });
  });

  describe('validateBaseURL', () => {
    it('should not throw when localhost is used in development', () => {
      expect(() => {
        validateBaseURL(false, 'http://localhost:8000/api');
      }).not.toThrow();
    });

    it('should not throw when localhost is NOT in baseURL in production', () => {
      expect(() => {
        validateBaseURL(true, 'https://api.example.com');
      }).not.toThrow();
    });

    it('should throw error when localhost is used in production', () => {
      expect(() => {
        validateBaseURL(true, 'http://localhost:8000/api');
      }).toThrow(/FATAL: baseURL must not contain "localhost" in production/);
    });

    it('should throw error when localhost appears anywhere in production URL', () => {
      expect(() => {
        validateBaseURL(true, 'https://localhost-production.com/api');
      }).toThrow(/FATAL: baseURL must not contain "localhost" in production/);
    });

    it('should not throw when not in production even with localhost in URL', () => {
      expect(() => {
        validateBaseURL(false, 'http://localhost-machine.com/api');
      }).not.toThrow();
    });
  });

  describe('httpClient module', () => {
    it('should export default httpClient with axios instance', async () => {
      // Import the real httpClient to verify it exports correctly
      const httpClientModule = await import('../api/httpClient');
      expect(httpClientModule.default).toBeDefined();
      expect(httpClientModule.default.defaults).toBeDefined();
      expect(httpClientModule.default.defaults.headers['Content-Type']).toBe('application/json');
    });

    it('should set correct baseURL in httpClient', async () => {
      const httpClientModule = await import('../api/httpClient');
      expect(httpClientModule.default.defaults.baseURL).toBeDefined();
      expect(typeof httpClientModule.default.defaults.baseURL).toBe('string');
    });

    it('should have Content-Type application/json header configured', async () => {
      const httpClientModule = await import('../api/httpClient');
      expect(httpClientModule.default.defaults.headers['Content-Type']).toBe('application/json');
    });
  });

  describe('axios instance behavior', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    afterEach(() => {
      vi.clearAllMocks();
    });

    it('should have axios instance with request and response methods', async () => {
      const httpClientModule = await import('../api/httpClient');
      const httpClient = httpClientModule.default;
      
      // Verify axios instance methods exist
      expect(typeof httpClient.get).toBe('function');
      expect(typeof httpClient.post).toBe('function');
      expect(typeof httpClient.put).toBe('function');
      expect(typeof httpClient.delete).toBe('function');
      expect(typeof httpClient.patch).toBe('function');
    });

    it('should time out API requests but not uploads', async () => {
      const { default: httpClient } = await import('../api/httpClient');
      const adapter = vi.fn(async (config) => ({ data: {}, status: 200, statusText: 'OK', headers: {}, config }));

      await httpClient.get('/fields/', { adapter });
      await httpClient.post('/notes/attachments/', new FormData(), { adapter });

      expect(adapter.mock.calls[0][0].timeout).toBe(API_REQUEST_TIMEOUT_MS);
      expect(adapter.mock.calls[1][0].timeout).toBe(0);
    });

    it('only dispatches a pinned export request in its originating project', async () => {
      const { default: httpClient } = await import('../api/httpClient');
      const adapter = vi.fn<AxiosAdapter>(async config => ({
        data: {}, status: 200, statusText: 'OK', headers: {}, config,
      }));
      const previous = localStorage.getItem('activeProjectId');
      try {
        localStorage.setItem('activeProjectId', '31');
        await httpClient.get('/crops/', { expectedProjectId: 31, adapter });
        localStorage.setItem('activeProjectId', '32');
        await expect(httpClient.get('/crops/?page=2', { expectedProjectId: 31, adapter })).rejects.toThrow();
        expect(adapter).toHaveBeenCalledTimes(1);
        expect(adapter.mock.calls[0][0].headers.get('X-Project-Id')).toBe('31');
      } finally {
        if (previous === null) localStorage.removeItem('activeProjectId');
        else localStorage.setItem('activeProjectId', previous);
      }
    });

    it('preserves explicit season scope on a single request without changing the saved selection', async () => {
      const { default: httpClient } = await import('../api/httpClient');
      const adapter = vi.fn<AxiosAdapter>(async config => ({
        data: {}, status: 200, statusText: 'OK', headers: {}, config,
      }));
      const keys = ['activeProjectId', 'activeSeasonId:31'] as const;
      const original = keys.map(key => localStorage.getItem(key));
      localStorage.setItem(keys[0], '31');
      localStorage.setItem(keys[1], '9');
      try {
        await httpClient.patch('/tasks/7/', {}, { adapter, headers: { 'X-Season-Id': 10 } });
        await httpClient.patch('/tasks/7/', {}, { adapter, headers: { 'X-Season-Id': null } });
        await httpClient.patch('/tasks/7/', {}, { adapter });
        expect(adapter.mock.calls[0][0].headers.get('X-Season-Id')).toBe('10');
        expect(adapter.mock.calls[1][0].headers.toJSON()).not.toHaveProperty('X-Season-Id');
        expect(adapter.mock.calls[2][0].headers.get('X-Season-Id')).toBe('9');
        expect(localStorage.getItem(keys[1])).toBe('9');
      } finally {
        keys.forEach((key, index) => {
          const value = original[index];
          if (value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        });
      }
    });

    it('retries only metadata when the grower saves the dimensions for a later season', async () => {
      const { default: httpClient } = await import('../api/httpClient');
      const adapter = vi.fn<AxiosAdapter>()
        .mockImplementationOnce(async config => {
          throw new AxiosError('Conflict', '409', config, undefined, {
            config, status: 409, statusText: 'Conflict', headers: {},
            data: { code: 'geometry_preview_required', kind: 'bed', id: 3, season: 9 },
          });
        })
        .mockImplementationOnce(async config => ({ config, status: 200, statusText: 'OK', headers: {},
          data: { name: 'Renamed bed', width_m: 1 } }));
      const unregister = registerGeometryChangeHandler(async () => 'later_season');
      try {
        const { data } = await httpClient.put('/beds/3/', {
          name: 'Renamed bed', soil_type: 'loam', notes: 'Mulched',
          width_m: 1.5, length_m: 10, area_sqm: '15.0', field: 4, graphic_position_edit: true,
          layout: { x: 18, y: 30, runs_across_parcel: true },
        }, { adapter });
        expect(data.width_m).toBe(1);
        expect(adapter).toHaveBeenCalledTimes(2);
        const retry = adapter.mock.calls[1][0];
        expect(retry).toMatchObject({ method: 'patch', url: '/beds/3/' });
        expect(JSON.parse(retry.data)).toEqual({ name: 'Renamed bed', soil_type: 'loam', notes: 'Mulched' });
      } finally {
        unregister();
      }
    });

    describe('while the backend is not serving', () => {
      const refusal = (config: Parameters<AxiosAdapter>[0], code = 'maintenance') => new AxiosError(
        'Service Unavailable', '503', config, undefined, {
          config, status: 503, statusText: 'Service Unavailable', headers: { 'retry-after': '60' },
          data: { code, detail: 'OpenFarmPlanner is being updated.', retry_after: 60 },
        },
      );
      beforeEach(() => vi.useFakeTimers());
      afterEach(() => vi.useRealTimers());

      it('retries a safe read a bounded number of times with the capped Retry-After', async () => {
        const { default: httpClient } = await import('../api/httpClient');
        const adapter = vi.fn<AxiosAdapter>(async config => { throw refusal(config); });
        const result = httpClient.get('/crops/', { adapter }).catch(error => error);
        await vi.advanceTimersByTimeAsync(9_999);
        expect(adapter).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(adapter).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(adapter).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(adapter).toHaveBeenCalledTimes(3);
        expect((await result).response.status).toBe(503);
      });

      it('recovers when the backend answers again', async () => {
        const { default: httpClient } = await import('../api/httpClient');
        const adapter = vi.fn<AxiosAdapter>()
          .mockImplementationOnce(async config => { throw refusal(config); })
          .mockImplementationOnce(async config => ({
            config, status: 200, statusText: 'OK', headers: {}, data: { ok: true },
          }));
        const result = httpClient.get('/crops/', { adapter });
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await result).data).toEqual({ ok: true });
      });

      it.each(['post', 'put', 'patch', 'delete'] as const)('never replays a %s', async (method) => {
        const { default: httpClient } = await import('../api/httpClient');
        const adapter = vi.fn<AxiosAdapter>(async config => { throw refusal(config, 'write_locked'); });
        const result = httpClient.request({ method, url: '/crops/3/', data: {}, adapter }).catch(error => error);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(adapter).toHaveBeenCalledTimes(1);
        expect((await result).response.status).toBe(503);
      });

      it('does not retry other failures of a read', async () => {
        const { default: httpClient } = await import('../api/httpClient');
        const adapter = vi.fn<AxiosAdapter>(async config => {
          throw new AxiosError('Server Error', '500', config, undefined, {
            config, status: 500, statusText: 'Server Error', headers: {}, data: {},
          });
        });
        const result = httpClient.get('/crops/', { adapter }).catch(error => error);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(adapter).toHaveBeenCalledTimes(1);
        expect((await result).response.status).toBe(500);
      });

      it('does not retry a bare 503 of a read, which keeps its own error handling', async () => {
        const { default: httpClient } = await import('../api/httpClient');
        const adapter = vi.fn<AxiosAdapter>(async config => {
          throw new AxiosError('Service Unavailable', '503', config, undefined, {
            config, status: 503, statusText: 'Service Unavailable', headers: {}, data: { detail: 'Preview unavailable' },
          });
        });
        const result = httpClient.get('/history/project/restore-preview/', { adapter }).catch(error => error);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(adapter).toHaveBeenCalledTimes(1);
        expect((await result).response.status).toBe(503);
      });

      it.each([502, 504])('retries a read the proxy answered with %i while the backend restarts', async (status) => {
        const { default: httpClient } = await import('../api/httpClient');
        const adapter = vi.fn<AxiosAdapter>(async config => {
          throw new AxiosError('Gateway', String(status), config, undefined, {
            config, status, statusText: 'Gateway', headers: {}, data: '',
          });
        });
        const result = httpClient.get('/crops/', { adapter }).catch(error => error);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(adapter).toHaveBeenCalledTimes(3);
        expect((await result).response.status).toBe(status);
      });

      it('stops waiting when the request is aborted', async () => {
        const { default: httpClient } = await import('../api/httpClient');
        const adapter = vi.fn<AxiosAdapter>(async config => { throw refusal(config); });
        const controller = new AbortController();
        const result = httpClient.get('/crops/', { adapter, signal: controller.signal }).catch(error => error);
        await vi.advanceTimersByTimeAsync(100);
        controller.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect((await result).code).toBe('ERR_CANCELED');
        expect(adapter).toHaveBeenCalledTimes(1);
      });

      it.each([502, 503])(
        'keeps retrying a safe read returning %i during a known update until the backend answers',
        async (status) => {
          const { getDeployStatus, publishDeployStatus, resetDeployStatusStore } = await import(
            '../deployAnnouncement/deployStatusStore'
          );
          const { default: httpClient } = await import('../api/httpClient');
          resetDeployStatusStore();
          publishDeployStatus({ phase: 'updating', maintenanceLocked: true });
          try {
            let calls = 0;
            const adapter = vi.fn<AxiosAdapter>(async config => {
              calls += 1;
              if (calls <= 6) {
                throw new AxiosError('Unavailable', String(status), config, undefined, {
                  config, status, statusText: 'Unavailable', headers: { 'retry-after': '60' }, data: {},
                });
              }
              return { config, status: 200, statusText: 'OK', headers: {}, data: { items: [1] } };
            });
            const promise = httpClient.get('/crops/', { adapter });
            await vi.advanceTimersByTimeAsync(1_000);
            expect(getDeployStatus().waitingReadCount).toBe(1);
            await vi.advanceTimersByTimeAsync(35_000);
            expect((await promise).data).toEqual({ items: [1] });
            expect(adapter).toHaveBeenCalledTimes(7);
            expect(getDeployStatus().waitingReadCount).toBe(0);
          } finally {
            resetDeployStatusStore();
          }
        },
      );

      it('never replays writes during a known update', async () => {
        const { publishDeployStatus, resetDeployStatusStore } = await import(
          '../deployAnnouncement/deployStatusStore'
        );
        const { default: httpClient } = await import('../api/httpClient');
        resetDeployStatusStore();
        publishDeployStatus({ phase: 'updating', maintenanceLocked: true });
        try {
          const adapter = vi.fn<AxiosAdapter>(async config => {
            throw new AxiosError('Bad Gateway', '502', config, undefined, {
              config, status: 502, statusText: 'Bad Gateway', headers: {}, data: {},
            });
          });
          const result = httpClient.post('/crops/', { name: 'Tomate' }, { adapter }).catch(error => error);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(adapter).toHaveBeenCalledTimes(1);
          expect((await result).response.status).toBe(502);
        } finally {
          resetDeployStatusStore();
        }
      });

      it('decrements waitingReadCount when an update-wait read is aborted', async () => {
        const { getDeployStatus, publishDeployStatus, resetDeployStatusStore } = await import(
          '../deployAnnouncement/deployStatusStore'
        );
        const { default: httpClient } = await import('../api/httpClient');
        resetDeployStatusStore();
        publishDeployStatus({ phase: 'updating', maintenanceLocked: true });
        try {
          const adapter = vi.fn<AxiosAdapter>(async config => {
            throw new AxiosError('Bad Gateway', '502', config, undefined, {
              config, status: 502, statusText: 'Bad Gateway', headers: {}, data: {},
            });
          });
          const controller = new AbortController();
          const result = httpClient.get('/crops/', { adapter, signal: controller.signal }).catch(e => e);
          await vi.advanceTimersByTimeAsync(100);
          expect(getDeployStatus().waitingReadCount).toBe(1);
          controller.abort();
          await vi.advanceTimersByTimeAsync(0);
          await result;
          expect(getDeployStatus().waitingReadCount).toBe(0);
        } finally {
          resetDeployStatusStore();
        }
      });

      it('does not put /deploy-announcement/ into extended update-wait retries', async () => {
        const { getDeployStatus, publishDeployStatus, resetDeployStatusStore } = await import(
          '../deployAnnouncement/deployStatusStore'
        );
        const { default: httpClient } = await import('../api/httpClient');
        resetDeployStatusStore();
        publishDeployStatus({ phase: 'updating', maintenanceLocked: true });
        try {
          const adapter = vi.fn<AxiosAdapter>(async config => { throw refusal(config); });
          const result = httpClient.get('/deploy-announcement/', { adapter }).catch(error => error);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(adapter).toHaveBeenCalledTimes(3);
          expect(getDeployStatus().waitingReadCount).toBe(0);
          expect((await result).response.status).toBe(503);
        } finally {
          resetDeployStatusStore();
        }
      });
    });

    it('should have interceptors object', async () => {
      const httpClientModule = await import('../api/httpClient');
      const httpClient = httpClientModule.default;
      
      expect(httpClient.interceptors).toBeDefined();
      expect(httpClient.interceptors.request).toBeDefined();
      expect(httpClient.interceptors.response).toBeDefined();
    });
  });
});
