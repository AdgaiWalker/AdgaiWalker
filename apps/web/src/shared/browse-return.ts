export interface BrowseReturnTarget {
  href: string;
  label: string;
  scrollY?: number;
}

export interface BrowseLocationState {
  fromBrowse?: BrowseReturnTarget;
  restoreScrollY?: number;
}
