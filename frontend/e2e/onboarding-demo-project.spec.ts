import { expect, test, type Page } from '@playwright/test';
import type { ProjectPayload } from '../src/api/api';
import type { PaginatedResponse } from '../src/api/types';
import { apiRequest, setupUserWithoutProjects, waitForPageStable } from './utils';

async function login(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('E-Mail').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
}

test.describe('first-project onboarding', () => {
  test('creates and opens a personal demo project from the onboarding screen', async ({ page, request }, testInfo) => {
    const user = await setupUserWithoutProjects(request, `onboarding-demo-${testInfo.workerIndex}`);

    await login(page, user.email, user.password);

    await expect(page).toHaveURL(/\/app\/project-selection/);
    await expect(page.getByRole('button', { name: 'Demo-Projekt erstellen' })).toBeVisible();
    await page.getByRole('button', { name: 'Demo-Projekt erstellen' }).focus();
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(/\/app\/fields-beds/);
    await expect(page.getByText('Dieses Projekt enthält Beispieldaten.')).toBeVisible();
    await expect(page.locator('.project-switcher-label', { hasText: 'Solawi Sonnenacker' })).toBeVisible();
    await expect(page.getByText('Acker am Bach')).toBeVisible();
    await expect(page.getByText('Karotten 1')).toBeVisible();

    await page.goto('/app/seed-demand');
    await waitForPageStable(page, /Saatgutbedarf/);
    await expect(page.getByText('Karotte')).toBeVisible();

    await page.goto('/app/crops');
    await waitForPageStable(page, /Kulturbibliothek/);
    await expect(page.getByRole('heading', { name: /Apfel/ })).toBeVisible();

    await page.goto('/app/dashboard');
    await expect(page.getByRole('heading', { name: 'Aufgaben', exact: true })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Zaun am Pachtacker prüfen', exact: true })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Beete jäten', exact: true })).toBeVisible();
    await expect(page.getByTestId('task-drag-hint')).toBeVisible();
    const templates = await apiRequest<{ results: { crop: number; title: string }[] }>(
      page, 'GET', '/crop-task-templates/',
    );
    const tomato = templates.results.find((template) => template.title === 'Tomaten anbinden');
    expect(tomato).toBeDefined();
    await page.goto(`/app/crops?cropId=${tomato!.crop}`);
    await expect(page.getByText('Tomaten anbinden', { exact: true })).toBeVisible();
    await expect(page.getByText('Solanum lycopersicum', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Weitere Aktionen — Bingenheimer Saatgut', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Lieferantendaten bearbeiten: Bingenheimer Saatgut', exact: true }).click();
    const suppliers = page.getByRole('dialog', { name: 'Lieferanten & Packungsgrößen' });
    await expect(suppliers).toBeVisible();
    await expect(suppliers.getByRole('combobox', { name: 'Saatgutstatus' })).toHaveCount(1);
    await suppliers.getByRole('button', { name: 'Abbrechen' }).click();
  });

  test('opens the overview with the project-start checklist after creating empty projects from project selection', async ({ page, request }, testInfo) => {
    const user = await setupUserWithoutProjects(request, `onboarding-empty-${testInfo.workerIndex}`);

    const waitForPost = async (path: string, status: number) => {
      const response = await page.waitForResponse(res =>
        res.url().endsWith(path) && res.request().method() === 'POST');
      expect(response.status(), path).toBe(status);
      return response;
    };

    const submitNewEmptyProject = async (projectName: string): Promise<ProjectPayload> => {
      await expect(page.getByRole('heading', { name: 'Projekt anlegen' })).toBeVisible();
      const nameInput = page.getByRole('textbox', { name: 'Projektname' });
      await expect(nameInput).toBeFocused();
      await nameInput.fill(projectName);

      // A user with one membership can also get that project by default on reload.
      // Check the explicit switch as well as the resulting project context.
      const [project, switched] = await Promise.all([
        waitForPost('/api/projects/', 201).then(response => response.json() as Promise<ProjectPayload>),
        waitForPost('/api/projects-switch/', 200),
        page.waitForEvent('load'),
        page.getByRole('button', { name: 'Projekt anlegen', exact: true }).click(),
      ]);
      expect(project.name).toBe(projectName);
      expect(switched.request().postDataJSON().project_id).toBe(project.id);
      return project;
    };

    await login(page, user.email, user.password);

    await expect(page).toHaveURL(/\/app\/project-selection/);
    await page.getByRole('button', { name: 'Leeres Projekt anlegen' }).click();
    const firstProjectName = 'E2E Onboarding';
    const firstProject = await submitNewEmptyProject(firstProjectName);

    await expect(page).toHaveURL(/\/app\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Projektstart', exact: true })).toBeVisible();
    await expect(page.locator('.project-switcher-label')).toHaveText(firstProjectName);
    expect(await page.evaluate(() => localStorage.getItem('activeProjectId'))).toBe(String(firstProject.id));
    const locations = await apiRequest<PaginatedResponse<{ id: number; project: number; name: string }>>(page, 'GET', '/locations/');
    expect(locations).toMatchObject({ count: 1, results: [{ project: firstProject.id, name: firstProjectName }] });

    // The season is its own step ahead of the first planting plan (#3323).
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      location: locations.results[0].id, name: 'Nordacker',
    });
    await apiRequest(page, 'POST', '/beds/', { field: field.id, name: 'Beet 1', area_sqm: 12 });
    await apiRequest(page, 'POST', '/crops/', { name: 'Testsalat' });
    await page.reload();
    await expect(page.getByRole('link', { name: 'Anbauplan hinzufügen' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Saison anlegen', exact: true }).click();
    const seasonDialog = page.getByRole('dialog', { name: 'Erste Saison anlegen' });
    await Promise.all([
      page.waitForEvent('load'),
      seasonDialog.getByRole('button', { name: 'Anlegen', exact: true }).click(),
    ]);
    await expect(page.getByRole('link', { name: 'Anbauplan hinzufügen' })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Saison anlegen', exact: true })).toHaveCount(0);

    await page.goto('/app/project-selection');
    await expect(page.getByRole('heading', { name: 'Projekt wechseln', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Neues Projekt' }).click();
    const secondProjectName = 'E2E Second Project';
    const secondProject = await submitNewEmptyProject(secondProjectName);

    await expect(page).toHaveURL(/\/app\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Projektstart', exact: true })).toBeVisible();
    await expect(page.locator('.project-switcher-label')).toHaveText(secondProjectName);
    expect(await page.evaluate(() => localStorage.getItem('activeProjectId'))).toBe(String(secondProject.id));

    await page.goBack();
    await expect(page).not.toHaveURL(/\/app\/project-selection/);
  });
});
