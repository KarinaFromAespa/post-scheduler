const store = require('./store');
const facebook = require('./facebook');
const media = require('./media');

// In-flight publishes, keyed by post id. Two concurrent publish-now
// calls, a publish-now racing the 1-minute tick, or a POST with
// publishNow racing either, must not all call Facebook — the old
// check-then-act guard (status !== 'published') only stopped sequential
// retries after a lost response, not concurrent ones. A second caller
// shares the first caller's promise and gets the same result, so a post
// is published to Facebook exactly once no matter how many callers ask.
const inFlight = new Map();

function isTransient(err) {
  if (!err) return false;
  if (typeof err.message === 'string' && err.message.includes('timed out')) return true;
  if (typeof err.status === 'number' && (err.status >= 500 || err.status === 429)) return true;
  if (typeof err.code === 'number' && [4, 17, 32, 613, 80001].includes(err.code)) return true;
  return false;
}

async function publishOne(post) {
  const existing = inFlight.get(post.id);
  if (existing) return existing;
  const promise = publishOneInner(post).finally(() => {
    if (inFlight.get(post.id) === promise) inFlight.delete(post.id);
  });
  inFlight.set(post.id, promise);
  return promise;
}

async function publishOneInner(post) {
  store.upsertPost({ ...post, status: 'publishing', updatedAt: new Date().toISOString() });
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const result = await facebook.publishPost(post, media.mediaFor(post));
      if (!result.ok) throw new Error(result.reason);
      // A publish only counts when Facebook returns a post ID. Without one
      // the post stays failed and its media is kept, so a retry can use it —
      // the old code marked any {ok:true} as published and deleted the media.
      if (!result.facebookPostId) {
        throw new Error('Facebook accepted the post but returned no post ID; keeping it queued and its media intact.');
      }
      const done = {
        ...post, status: 'published', facebookPostId: result.facebookPostId,
        failureReason: null, updatedAt: new Date().toISOString(),
      };
      store.upsertPost(done);
      media.deleteMedia(post);
      return done;
    } catch (err) {
      lastError = err;
      // Only transient failures are worth retrying (a timeout, a 5xx, or
      // a rate-limit). A validation error ("Story needs one photo", "No
      // Page connected", an invalid token) will fail the same way every
      // time, and retrying a call whose response was lost would publish
      // a duplicate — so fail fast on anything that is not transient.
      if (!isTransient(err)) break;
      // Two more tries before giving up — a short wait in between, growing
      // each time, so a brief Facebook hiccup doesn't fail the post.
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    }
  }
  const failed = {
    ...post, status: 'failed', failureReason: lastError ? lastError.message : 'Unknown error',
    updatedAt: new Date().toISOString(),
  };
  store.upsertPost(failed);
  return failed;
}

function duePosts() {
  if (store.isQueuePaused()) return [];
  const now = Date.now();
  return store.allPosts().filter(
    (p) => p.status === 'scheduled' && p.scheduledAt && Date.parse(p.scheduledAt) <= now,
  );
}

async function runOnce() {
  for (const post of duePosts()) {
    await publishOne(post);
  }
}

// The 1-minute timer fires whether or not the previous run finished. A
// slow publish (a video story can take minutes with retries) let several
// runs overlap, each grabbing a different due post, so all of them sat in
// "publishing" at once and a stuck one blocked nothing cleanly. Runs are
// serialized — a tick while one is in flight is skipped.
let running = false;
function start() {
  setInterval(() => {
    if (running) return;
    running = true;
    runOnce().catch(console.error).finally(() => { running = false; });
  }, 60 * 1000);
  running = true;
  runOnce().catch(console.error).finally(() => { running = false; });
}

module.exports = { start, runOnce, publishOne };
