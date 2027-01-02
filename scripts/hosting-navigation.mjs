// Docker network changes can briefly interrupt Chromium navigation. The error
// page they bring up can in turn interrupt the next attempt.
const INTERRUPTED = ["net::ERR_NETWORK_CHANGED", "interrupted by another navigation to \"chrome-error://"];

export async function navigate(page, url) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await page.goto(url);
    } catch (error) {
      if (attempt >= 3 || !INTERRUPTED.some(text => String(error.message).includes(text))) throw error;
      console.warn(`Navigation interrupted by a network change; retrying (${attempt}/2)`);
    }
  }
}

/**
 * Runs `steps`, and once more when they fail after the browser lost a request
 * to a network change. Any other failure is reported at once.
 */
export async function survivingNetworkChange(page, steps) {
  let lost;
  const note = request => {
    if (request.failure()?.errorText === "net::ERR_NETWORK_CHANGED") lost ??= request.url();
  };
  page.on("requestfailed", note);
  try {
    return await steps();
  } catch (error) {
    if (!lost) throw error;
    console.warn(`A network change lost ${lost}; starting again`);
    return await steps();
  } finally {page.off("requestfailed", note);}
}
