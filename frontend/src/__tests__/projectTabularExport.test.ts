import { describe, expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import i18n from '../i18n';
import { loadLanguages } from '../i18n/config';
import { writeCsvArchive } from '../export/tabularFile';
import { downloadProjectSpreadsheet, projectSheets, type ProjectDataset } from '../projects/projectTabularExport';
import http from '../api/httpClient';

const fixture: ProjectDataset = {
  version: 1, project_id: '13', timestamp: '2026-03-29T04:05:06Z',
  domains: {
    project: {
      columns: [{ key: 'id', type: 'id', target: null }, { key: 'name', type: 'string', target: null }],
      rows: [['13', 'Ferme']],
    },
    crop: {
      columns: [{ key: 'id', type: 'id', target: null }, { key: 'name', type: 'string', target: null },
        { key: 'tags', type: 'json', target: null }, { key: 'project_id', type: 'id', target: 'project' }],
      rows: [['007', '=été 豆', ['frais', '豆'], '13']],
    },
    seed_package: {
      columns: [{ key: 'crop_id', type: 'id', target: 'crop' }, { key: 'size_value', type: 'number', target: null }],
      rows: [['007', '2.5']],
    },
  },
};

describe('whole-project spreadsheets', () => {
  it.each(['de', 'en', 'fr', 'es', 'it', 'pt', 'nl'])('localizes sheets in %s and retains neutral keys, relationships and nested data', async language => {
    await loadLanguages([language]);
    const t = i18n.getFixedT(language);
    const files = unzipSync(writeCsvArchive(projectSheets(fixture, 'csv', t)));
    const csv = (key: string) => strFromU8(files[t(key) + '.csv']);
    expect(Object.keys(files)).toHaveLength(4);
    expect(csv('projectInvitations:tabular.manifest')).toContain('2026-03-29T04:05:06Z');
    expect(csv('crops:history.objectTypes.seedPackage')).toContain("007,'=été 豆,2.5");
    expect(csv('crops:history.objectTypes.crop')).toContain('[project_name]');
    expect(csv('crops:history.objectTypes.crop')).toContain('""豆""');
  });

  it('refuses to download a different project or a snapshot received after a switch', async () => {
    const get = vi.spyOn(http, 'get').mockResolvedValue({ data: fixture });
    try {
      localStorage.setItem('activeProjectId', '12');
      await expect(downloadProjectSpreadsheet(12, 'ods', i18n.t)).rejects.toThrow('Unexpected project');
      await expect(downloadProjectSpreadsheet(13, 'ods', i18n.t)).rejects.toThrow('active project changed');
      expect(get).toHaveBeenLastCalledWith('/project-tabular-export/', { expectedProjectId: 13 });
    } finally {
      get.mockRestore();
      localStorage.removeItem('activeProjectId');
    }
  });
});
