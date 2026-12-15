export enum ParamNames {
  // URL of a track file (multiple).
  trackUrl = 'track',
  // ID of a track group (multiple).
  groupId = 'id',
  // Encoded route.
  route = 'p',
  league = 'l',
  speed = 's',
  view3d = '3d',
}
// Pushes the current URL on the stack to create a checkpoint.
export function pushCurrentState(): void {
  history.pushState(history.state, '', getCurrentUrl().href);
}

// Returns whether the URL contains any track or route.
//
// When the URL contains a track or a route, flyXC would center on that.
export function hasTrackOrRoute(): boolean {
  const params = getSearchParams();
  return params.has(ParamNames.groupId) || params.has(ParamNames.trackUrl) || params.has(ParamNames.route);
}

// Returns the list of values of an URL search parameter.
export function getUrlParamValues(name: string): string[] {
  return getSearchParams().getAll(name);
}

// Deletes all the values for the given parameter.
export function deleteUrlParam(name: string): void {
  const url = getCurrentUrl();
  const params = getSearchParams(url);
  if (params.has(name)) {
    params.delete(name);
    updateUrl(url);
  }
}

// Adds a value to the list of values for this parameter (if not already present).
export function addUrlParamValue(name: string, value: string): void {
  addUrlParamValues(name, [value]);
}

// Adds multiple values for the given parameter (skipping duplicates).
export function addUrlParamValues(name: string, values: Array<string | number>): void {
  const url = getCurrentUrl();
  const params = getSearchParams(url);
  const existing = new Set(params.getAll(name));
  let added = false;
  for (const v of values) {
    const str = String(v);
    if (!existing.has(str)) {
      existing.add(str);
      params.append(name, str);
      added = true;
    }
  }
  if (added) {
    updateUrl(url);
  }
}

// Sets the value of an URL parameter.
export function setUrlParamValue(name: string, value: string): void {
  const url = getCurrentUrl();
  const params = getSearchParams(url);
  params.set(name, value);
  updateUrl(url);
}

// Removes a single value from the values of one parameter.
//
// Returns whether the values has effectively been removed (i.e. was present in the URL).
export function deleteUrlParamValue(name: string, value: string): boolean {
  let deleted = false;
  const url = getCurrentUrl();
  const params = getSearchParams(url);
  const values = params.getAll(name);
  params.delete(name);
  values.forEach((v) => {
    if (v == value) {
      deleted = true;
    } else {
      params.append(name, v);
    }
  });
  if (deleted) {
    updateUrl(url);
  }
  return deleted;
}

// Returns the current URL.
export function getCurrentUrl(): URL {
  return new URL(document.location.href);
}

// Returns the search params for the passed url.
export function getSearchParams(url: URL = getCurrentUrl()): URLSearchParams {
  return url.searchParams;
}

// Update the current URL without pushing a new state.
function updateUrl(url: URL) {
  history.replaceState(history.state, '', url.href);
}
