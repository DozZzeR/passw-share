export interface PersonalFolder {
  id: string;
  name: string;
  entries: string[];
}

export interface PersonalLayout {
  sort: 'title-asc' | 'title-desc' | 'manual';
  folders: PersonalFolder[];
}

export interface SavedLayout extends PersonalLayout {
  version: number;
}
