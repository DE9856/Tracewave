// Which folders become lines on the files map. Pure.

/** More lines than this and the map stops being readable. */
export const MAX_LINES = 12;
/** Folders with no more files than this are not split further. */
const SMALL = 10;

export interface FolderLine {
  /** POSIX folder path; '' for the workspace root. Ends in '/*' when only its own files. */
  id: string;
  label: string;
  files: string[];
}

interface Group {
  folder: string;
  files: string[];
  /** Holds only files directly in `folder`. */
  own: boolean;
}

/** Splits files into at most MAX_LINES folders, breaking up the biggest ones first. */
export function folderLines(files: readonly string[]): FolderLine[] {
  let groups: Group[] = files.length > 0 ? [{ folder: '', files: [...files], own: false }] : [];
  for (;;) {
    const bySize = groups
      .filter((g) => !g.own && (g.files.length > SMALL || g.folder === ''))
      .sort((a, b) => b.files.length - a.files.length);
    const next = bySize
      .map((g) => ({ g, parts: split(g) }))
      .find(({ parts }) => groups.length - 1 + parts.length <= MAX_LINES);
    if (!next) break;
    groups = groups.flatMap((g) => (g === next.g ? next.parts : [g]));
  }
  const taken = new Map<string, number>();
  for (const g of groups) taken.set(lastPart(g.folder), (taken.get(lastPart(g.folder)) ?? 0) + 1);
  return groups.map((g) => {
    const short = lastPart(g.folder);
    const label =
      g.folder === ''
        ? groups.length === 1
          ? 'files'
          : 'root files'
        : (taken.get(short) ?? 0) > 1
          ? g.folder.split('/').slice(-2).join('/')
          : short;
    return { id: g.own ? `${g.folder}/*` : g.folder, label, files: g.files };
  });
}

const lastPart = (folder: string): string => folder.slice(folder.lastIndexOf('/') + 1);

function split(group: Group): Group[] {
  const prefix = group.folder === '' ? '' : `${group.folder}/`;
  const parts = new Map<string, Group>();
  for (const file of group.files) {
    const rest = file.slice(prefix.length);
    const slash = rest.indexOf('/');
    const own = slash < 0;
    const folder = own ? group.folder : prefix + rest.slice(0, slash);
    const key = own ? '*' : folder;
    const part = parts.get(key);
    if (part) part.files.push(file);
    else parts.set(key, { folder, files: [file], own });
  }
  return [...parts.values()];
}
