import { Hono } from 'hono';
import { z } from 'zod';
import {
  createCategory,
  deleteCategory,
  findCategoryById,
  findCategoryBySlug,
  listCategories,
  renameCategory,
  slugForCategoryName,
} from '../db/categories';
import type { AppDependencies } from '../deps';
import type { CategoryRecord } from '../domain/tracker';
import { ApiError } from '../http/errors';
import { paginateArray, paginationQueryFields } from '../http/pagination';
import type { AppContext } from '../http/types';
import { parseQuery, readJsonBody, validateInput } from '../http/validation';

const createCategorySchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
});

const updateCategorySchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
});

export function serializeCategory(category: CategoryRecord) {
  return {
    id: category.id,
    name: category.name,
    slug: category.slug,
    isSystem: category.isSystem,
    source: category.source,
    createdAt: new Date(category.createdAt).toISOString(),
    updatedAt: new Date(category.updatedAt).toISOString(),
  };
}

export function createCategoryRoutes(deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();
  const clock = () => (deps.now ? deps.now() : Date.now());
  const id = () => (deps.generateId ? deps.generateId() : crypto.randomUUID());

  /** GET /v1/categories — categories for the signed-in user, paginated. */
  routes.get('/', async (c) => {
    const query = parseQuery(c, z.strictObject({ ...paginationQueryFields }));
    const categories = await listCategories(c.env.DB, c.get('userId'));
    const page = paginateArray(categories.map(serializeCategory), query.page, query.limit);
    return c.json({ data: page.items, pagination: page.pagination });
  });

  /** GET /v1/categories/:id — a single category. */
  routes.get('/:id', async (c) => {
    const category = await findCategoryById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!category) throw new ApiError(404, 'category_not_found', 'Category was not found');
    return c.json({ data: serializeCategory(category) });
  });

  /** POST /v1/categories — create a category. */
  routes.post('/', async (c) => {
    const input = validateInput(createCategorySchema, await readJsonBody(c));
    const slug = slugForCategoryName(input.name);
    if (!slug) throw new ApiError(400, 'validation_error', 'name must contain letters or numbers');
    const existing = await findCategoryBySlug(c.env.DB, c.get('userId'), slug);
    if (existing) throw new ApiError(409, 'category_exists', `Category "${slug}" already exists`);
    const category = await createCategory(c.env.DB, {
      id: id(),
      userId: c.get('userId'),
      name: input.name,
      slug,
      now: clock(),
    });
    return c.json({ data: serializeCategory(category) }, 201);
  });

  /** PATCH /v1/categories/:id — rename a category, cascading slug changes. */
  routes.patch('/:id', async (c) => {
    const input = validateInput(updateCategorySchema, await readJsonBody(c));
    const existing = await findCategoryById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!existing) throw new ApiError(404, 'category_not_found', 'Category was not found');
    if (existing.isSystem) throw new ApiError(409, 'system_category', 'System categories cannot be renamed');
    const slug = slugForCategoryName(input.name);
    if (!slug) throw new ApiError(400, 'validation_error', 'name must contain letters or numbers');
    if (slug !== existing.slug) {
      const conflict = await findCategoryBySlug(c.env.DB, c.get('userId'), slug);
      if (conflict && conflict.id !== existing.id) {
        throw new ApiError(409, 'category_exists', `Category "${slug}" already exists`);
      }
    }
    const updated = await renameCategory(c.env.DB, existing, input.name, slug, clock());
    return c.json({ data: serializeCategory(updated ?? existing) });
  });

  /** DELETE /v1/categories/:id — delete a category and detach references. */
  routes.delete('/:id', async (c) => {
    const existing = await findCategoryById(c.env.DB, c.get('userId'), c.req.param('id'));
    if (!existing) throw new ApiError(404, 'category_not_found', 'Category was not found');
    if (existing.isSystem) throw new ApiError(409, 'system_category', 'System categories cannot be deleted');
    const transactionsUpdated = await deleteCategory(c.env.DB, existing, clock());
    return c.json({ data: { id: existing.id, deleted: true, transactionsUpdated } });
  });

  return routes;
}
