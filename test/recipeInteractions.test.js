// Test Suite for Recipe Interactions API & Client Pipeline
import assert from 'node:assert';
import handler, { ensureRecipeInteractionsTables, isValidPostgresUrl } from '../api/recipe-interactions.js';

console.log('🧪 Starting Recipe Interactions Test Suite...\n');

// ----------------------------------------------------
// Test 1: PostgreSQL URL Validation
// ----------------------------------------------------
console.log('Test 1: PostgreSQL connection URL validation');
assert.strictEqual(
  isValidPostgresUrl('postgresql://neondb_owner:password@ep-sample.us-east-2.aws.neon.tech/neondb?sslmode=require'),
  true,
  'Valid Neon connection string should pass'
);
assert.strictEqual(
  isValidPostgresUrl('postgres://user:sample_pass@db.neon.tech/db'),
  true,
  'Valid postgres:// scheme should pass'
);
assert.strictEqual(isValidPostgresUrl(''), false, 'Empty string should fail');
assert.strictEqual(isValidPostgresUrl('postgresql://user:password@endpoint/db'), false, 'Placeholder URL should fail');
console.log('  ✅ PostgreSQL URL validation verified.');

// ----------------------------------------------------
// Test 2: Table Schema Definition
// ----------------------------------------------------
console.log('\nTest 2: ensureRecipeInteractionsTables schema definitions');
const executedSqlQueries = [];
const mockSql = async (strings, ...values) => {
  const query = strings.reduce((prev, curr, i) => prev + curr + (values[i] !== undefined ? `$${i + 1}` : ''), '');
  executedSqlQueries.push({ query, values });
  return [];
};
mockSql.query = async () => [];

await ensureRecipeInteractionsTables(mockSql);
assert.ok(executedSqlQueries.length >= 2, 'Must create recipe_interactions and recipe_comments');
const allQueriesText = executedSqlQueries.map(q => q.query).join(' ');
assert.ok(allQueriesText.includes('recipe_interactions'), 'Schema includes recipe_interactions table');
assert.ok(allQueriesText.includes('recipe_comments'), 'Schema includes recipe_comments table');
console.log('  ✅ Database schema tables successfully verified.');

// ----------------------------------------------------
// Test 3: Offline Fallback Responses when DATABASE_URL is unconfigured
// ----------------------------------------------------
console.log('\nTest 3: Offline fallback responses when DATABASE_URL is not configured');

function createMockReqRes(method, body = {}, url = '/api/recipe-interactions') {
  const req = {
    method,
    url,
    body,
    headers: { 'content-type': 'application/json' }
  };
  let statusCode = 200;
  let responseData = null;
  const res = {
    statusCode: 200,
    setHeader: () => {},
    status: function (code) { statusCode = code; return this; },
    json: function (data) { responseData = data; return this; },
    end: function (data) { if (data && !responseData) responseData = JSON.parse(data); }
  };
  return { req, res, getStatus: () => statusCode, getData: () => responseData };
}

const origDb = process.env.DATABASE_URL;
delete process.env.DATABASE_URL;

// Test GET offline
const { req: getReq, res: getRes, getData: getGetData } = createMockReqRes('GET', {}, '/api/recipe-interactions?recipeId=lid-tinola');
await handler(getReq, getRes);
const getResult = getGetData();
assert.strictEqual(getResult.offline, true, 'Without DATABASE_URL, GET returns offline: true');
assert.strictEqual(getResult.recipeId, 'lid-tinola');
assert.strictEqual(getResult.views, 0);

// Test POST view offline
const { req: viewReq, res: viewRes, getData: getViewData } = createMockReqRes('POST', { action: 'view', recipeId: 'lid-tinola' });
await handler(viewReq, viewRes);
const viewResult = getViewData();
assert.strictEqual(viewResult.offline, true, 'POST view offline returns offline: true');
assert.strictEqual(viewResult.success, true);

// Test POST like offline
const { req: likeReq, res: likeRes, getData: getLikeData } = createMockReqRes('POST', { action: 'like', recipeId: 'lid-tinola', delta: 1 });
await handler(likeReq, likeRes);
const likeResult = getLikeData();
assert.strictEqual(likeResult.offline, true, 'POST like offline returns offline: true');
assert.strictEqual(likeResult.success, true);

// Test POST comment offline
const { req: commentReq, res: commentRes, getData: getCommentData } = createMockReqRes('POST', {
  action: 'comment',
  recipeId: 'lid-tinola',
  userName: 'Nurse Joy',
  comment: 'Used Morton coarse non-iodized kosher salt and sayote.'
});
await handler(commentReq, commentRes);
const commentResult = getCommentData();
assert.strictEqual(commentResult.offline, true);
assert.strictEqual(commentResult.comment.userName, 'Nurse Joy');
assert.ok(commentResult.comment.comment.includes('non-iodized kosher salt'));

process.env.DATABASE_URL = origDb;
console.log('  ✅ Offline fallback responses verified.');

// ----------------------------------------------------
// Test 4: Local Interactions Storage Integration
// ----------------------------------------------------
console.log('\nTest 4: Client recipeInteractionsStorage integration');
const {
  isRecipeLiked,
  getCachedRecipeInteraction,
  setCachedRecipeInteraction
} = await import('../src/services/recipeInteractionsStorage.js');

// Mock localStorage if in node environment
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) || null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
}

assert.strictEqual(isRecipeLiked('lid-tinola'), false, 'Recipe initially unliked');
setCachedRecipeInteraction('lid-tinola', { views: 5, likes: 2, commentsCount: 1 });
const cached = getCachedRecipeInteraction('lid-tinola');
assert.strictEqual(cached.views, 5, 'Cached views should match');
assert.strictEqual(cached.likes, 2, 'Cached likes should match');
assert.strictEqual(cached.commentsCount, 1, 'Cached comments count should match');

console.log('  ✅ Client interactions storage verified.');

// ----------------------------------------------------
// Test 5: API GET/POST image_url persistence (without modifying schema)
// ----------------------------------------------------
console.log('\nTest 5: API GET/POST image_url persistence & ensureRecipeInteractionsTables unchanged');
{
  const { createRecipeInteractionsHandler } = await import('../api/recipe-interactions.js');
  const storedComments = [];
  const dbSql = async (strings, ...values) => {
    const q = strings.join(' ').trim();
    if (q.includes('INSERT INTO recipe_comments')) {
      const row = {
        id: values[0],
        recipeId: values[1],
        userId: values[2],
        userName: values[3],
        comment: values[4],
        imageUrl: values[5],
        createdAt: new Date().toISOString()
      };
      storedComments.unshift(row);
      return [row];
    }
    if (q.includes('FROM recipe_comments') && q.includes('WHERE recipe_id =')) {
      return storedComments.filter(c => c.recipeId === values[0]);
    }
    return [];
  };
  dbSql.query = async () => [];

  const dbHandler = createRecipeInteractionsHandler({
    createSql: () => dbSql,
    getAuthenticatedUser: async () => ({ id: 'user_photo_1', name: 'Chef Maria' })
  });

  process.env.DATABASE_URL = 'postgresql://neondb_owner:pass@ep-test.neon.tech/neondb?sslmode=require';
  try {
    // Text-only comment
    const textOnly = createMockReqRes('POST', {
      action: 'comment',
      recipeId: 'lid-tinola',
      comment: 'Fresh ginger works great.'
    });
    await dbHandler(textOnly.req, textOnly.res);
    assert.strictEqual(textOnly.getStatus(), 201);
    assert.strictEqual(textOnly.getData().comment.imageUrl, null);

    // Photo + text comment
    const withPhoto = createMockReqRes('POST', {
      action: 'comment',
      recipeId: 'lid-tinola',
      comment: 'Here is the kosher salt pack I used.',
      imageUrl: 'https://res.cloudinary.com/dego6hgcb/image/upload/v1/kosherai/receipts/salt.jpg'
    });
    await dbHandler(withPhoto.req, withPhoto.res);
    assert.strictEqual(withPhoto.getStatus(), 201);
    assert.strictEqual(
      withPhoto.getData().comment.imageUrl,
      'https://res.cloudinary.com/dego6hgcb/image/upload/v1/kosherai/receipts/salt.jpg'
    );

    // GET returns both with imageUrl intact
    const getWithPhotos = createMockReqRes('GET', {}, '/api/recipe-interactions?recipeId=lid-tinola');
    await dbHandler(getWithPhotos.req, getWithPhotos.res);
    assert.strictEqual(getWithPhotos.getStatus(), 200);
    assert.strictEqual(getWithPhotos.getData().comments.length, 2);
    assert.strictEqual(
      getWithPhotos.getData().comments[0].imageUrl,
      'https://res.cloudinary.com/dego6hgcb/image/upload/v1/kosherai/receipts/salt.jpg'
    );
    assert.ok(!allQueriesText.includes('image_url'), 'ensureRecipeInteractionsTables must not recreate or alter image_url');
  } finally {
    if (origDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = origDb;
  }
}
console.log('  ✅ API GET/POST image_url persistence verified.');

// ----------------------------------------------------
// Test 6: Online & Offline-to-Online Photo Attachment Sync
// ----------------------------------------------------
console.log('\nTest 6: Online photo upload and offline-to-online photo sync');
{
  const {
    postRecipeComment,
    syncPendingRecipeInteractions,
    getPendingRecipeActions
  } = await import('../src/services/recipeInteractionsStorage.js');

  globalThis.localStorage.clear();
  const origFetch = globalThis.fetch;
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const fakeDataUrl = 'data:image/jpeg;base64,' + Buffer.from('test-photo-bytes').toString('base64');
  let cloudinaryUploads = 0;
  const apiPosts = [];

  globalThis.fetch = async (url, opts = {}) => {
    if (String(url).includes('api.cloudinary.com')) {
      cloudinaryUploads++;
      return {
        ok: true,
        status: 200,
        json: async () => ({ secure_url: `https://res.cloudinary.com/dego6hgcb/image/upload/v${cloudinaryUploads}/tip.jpg` })
      };
    }
    if (String(url).includes('/api/recipe-interactions') && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      apiPosts.push(body);
      return {
        ok: true,
        status: 201,
        json: async () => ({ success: true, action: 'comment', comment: { ...body, createdAt: new Date().toISOString() } })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    // 1. Offline submission retains compressed data URL in queue & cache
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    const offlineComment = await postRecipeComment('lid-tinola', 'Nurse Joy', 'Offline tip with photo', fakeDataUrl);
    assert.strictEqual(offlineComment.imageUrl, fakeDataUrl, 'Offline tip must retain its photo data URL');
    assert.strictEqual(getPendingRecipeActions().length, 1, 'Offline tip must be queued');
    assert.strictEqual(cloudinaryUploads, 0, 'Must not attempt Cloudinary upload while offline');

    // 2. Connectivity returns -> syncPendingRecipeInteractions uploads to Cloudinary first, then posts secure_url
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
    const syncRes = await syncPendingRecipeInteractions();
    assert.strictEqual(syncRes.synced, 1);
    assert.strictEqual(syncRes.remaining, 0);
    assert.strictEqual(cloudinaryUploads, 1, 'Queued photo must upload to Cloudinary when back online');
    assert.strictEqual(apiPosts.length, 1);
    assert.strictEqual(apiPosts[0].imageUrl, 'https://res.cloudinary.com/dego6hgcb/image/upload/v1/tip.jpg');

    // 3. Online photo+text submission uploads to Cloudinary and posts secure_url
    const onlineComment = await postRecipeComment('lid-tinola', 'Nurse Joy', 'Online photo tip', fakeDataUrl);
    assert.strictEqual(cloudinaryUploads, 2);
    assert.strictEqual(onlineComment.imageUrl, 'https://res.cloudinary.com/dego6hgcb/image/upload/v2/tip.jpg');
  } finally {
    globalThis.fetch = origFetch;
    if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
  }
}
console.log('  ✅ Online & offline-to-online photo attachment sync verified.');

// ----------------------------------------------------
// Test 7: CookModeTab Comments Drawer Photo UI & Lightbox
// ----------------------------------------------------
console.log('\nTest 7: CookModeTab renders camera upload, preview, lazy image, and lightbox');
{
  const { renderRecipeCommentsDrawer } = await import('../src/components/CookModeTab.js');
  setCachedRecipeInteraction('lid-tinola', {
    views: 3,
    likes: 1,
    commentsCount: 1,
    comments: [{
      id: 'c_img_1',
      recipeId: 'lid-tinola',
      userName: 'Maria',
      comment: 'Verified brand!',
      imageUrl: 'https://res.cloudinary.com/dego6hgcb/image/upload/v1/brand.jpg',
      createdAt: new Date().toISOString()
    }]
  });

  const html = renderRecipeCommentsDrawer(
    { id: 'lid-tinola', title: 'Low-Iodine Chicken Tinola' },
    {
      user: { id: 'u1', name: 'Maria' },
      commentPhotoPreview: 'data:image/jpeg;base64,abc',
      commentImageLightboxUrl: 'https://res.cloudinary.com/dego6hgcb/image/upload/v1/brand.jpg'
    }
  );
  assert.ok(html.includes('id="comment-photo-btn"'), 'Camera upload button must render');
  assert.ok(html.includes('id="comment-photo-input"'), 'Hidden file input must render');
  assert.ok(html.includes('id="remove-comment-photo-btn"'), 'Remove photo button must render when preview is set');
  assert.ok(html.includes('loading="lazy"'), 'Attached comment images must use lazy loading');
  assert.ok(html.includes('data-comment-image-url="https://res.cloudinary.com/dego6hgcb/image/upload/v1/brand.jpg"'), 'Click-to-view trigger must render');
  assert.ok(html.includes('id="comment-image-lightbox-overlay"'), 'Full-size lightbox must render when open');
}
console.log('  ✅ CookModeTab photo attachment UI & lightbox verified.');

// ----------------------------------------------------
// Test 8: Mobile Drawer Viewport, Unified Scroll & Keyboard UX
// ----------------------------------------------------
console.log('\nTest 8: Mobile drawer unified scroll, 100dvh, safe-area footer & visualViewport handling');
{
  const fs = await import('node:fs');
  const { renderRecipeCommentsDrawer } = await import('../src/components/CookModeTab.js');
  const drawerHtml = renderRecipeCommentsDrawer(
    { id: 'lid-tinola', title: 'Low-Iodine Chicken Tinola' },
    { user: { id: 'u1', name: 'Maria' } }
  );
  assert.ok(drawerHtml.includes('comments-drawer-mobile-bar'), 'Compact mobile pinned top bar must render');
  assert.ok(drawerHtml.includes('id="comments-drawer-scroll"'), 'Unified scroll container must wrap header and comments');
  assert.ok(drawerHtml.includes('comments-composer-textarea'), 'Auto-growing composer textarea class must be present');

  const cssSrc = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.ok(cssSrc.includes('height: 100dvh;'), 'Overlay must use 100dvh with 100vh fallback');
  assert.ok(cssSrc.includes('@media (max-width: 768px)'), 'Mobile drawer rules must be scoped to max-width: 768px');
  assert.ok(cssSrc.includes('env(safe-area-inset-bottom, 0px)'), 'Mobile composer footer must account for bottom safe-area inset');
  assert.ok(cssSrc.includes('-webkit-overflow-scrolling: touch;'), 'Unified mobile scroll container must support touch momentum scrolling');

  const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.ok(mainSrc.includes('window.visualViewport'), 'main.js must listen to visualViewport for mobile keyboard resize');
  assert.ok(mainSrc.includes('__kosheraiCommentsViewportCleanup'), 'main.js must clean up viewport and focus listeners');
  assert.ok(mainSrc.includes("scrollIntoView({ block: 'nearest'"), 'main.js must keep focused input visible without resetting scroll');
}
console.log('  ✅ Mobile drawer viewport, unified scroll, and keyboard UX verified.');

console.log('\n🎉 ALL RECIPE INTERACTIONS TESTS PASSED SUCCESSFULLY!');
