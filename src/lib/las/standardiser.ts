export interface CustomAliasEntry {
  id: string;
  alias: string;
  standardMnemonic: string;
  addedBy: string;
  addedAt: string; // ISO 8601 string
  userId?: string;
  userEmail?: string;
  organizationId?: string | null;
  scope?: "personal" | "company";
  canModify?: boolean;
  wellCount?: number;
  suggestGlobal?: boolean;
}

export type CurveCategory =
  | 'DEPTH'
  | 'TRAJECTORY'
  | 'GAMMA'
  | 'DENSITY'
  | 'POROSITY'
  | 'SONIC'
  | 'RESISTIVITY'
  | 'CALIPER'
  | 'POTENTIAL'
  | 'TEMPERATURE'
  | 'OTHER';

export interface StandardCurveDef {
  standardMnemonic: string;
  name: string;
  category: CurveCategory;
  standardUnit: string;
  acceptableUnits: string[];
  aliases: string[];
  customAliases?: CustomAliasEntry[];
  minPhysical: number;
  maxPhysical: number;
  description: string;
}

// Unit lists shared by standard curves
const RES_UNITS = ['OHMM', 'OHM.M', 'OHM-M', 'OHMS'];
const POROSITY_UNITS = ['V/V', 'PU', 'P.U.', '%', 'PERCENT', 'PCT', 'DECIMAL', 'M3/M3', 'FRAC'];
const DEPTH_UNITS = ['FT', 'M', 'FEET', 'METERS', 'METRES'];

export const STANDARD_CURVES: Record<string, StandardCurveDef> = {
  DEPT: {
    standardMnemonic: 'DEPT',
    name: 'Measured Depth',
    category: 'DEPTH',
    standardUnit: 'FT',
    acceptableUnits: DEPTH_UNITS,
    aliases: ['DEPT', 'DEPTH', 'MD', 'DEPT_FT', 'DEPT_M'],
    minPhysical: 0,
    maxPhysical: 25000,
    description: 'Measured depth along borehole trajectory',
  },
  TVD: {
    standardMnemonic: 'TVD',
    name: 'True Vertical Depth',
    category: 'TRAJECTORY',
    standardUnit: 'FT',
    acceptableUnits: DEPTH_UNITS,
    aliases: ['TVD', 'TVDEPTH'],
    minPhysical: 0,
    maxPhysical: 25000,
    description: 'True vertical depth',
  },
  GR: {
    standardMnemonic: 'GR',
    name: 'Gamma Ray',
    category: 'GAMMA',
    standardUnit: 'GAPI',
    acceptableUnits: ['GAPI', 'API', 'EU', 'CPS'],
    aliases: ['GR', 'GAMMA', 'GRC', 'GAM', 'GR_CORR', 'GRR', 'SGR', 'ECGR', 'HGR', 'GRS'],
    minPhysical: 0,
    maxPhysical: 150,
    description: 'Natural gamma ray radiation log',
  },
  CGR: {
    standardMnemonic: 'CGR',
    name: 'Computed Gamma Ray (K+Th)',
    category: 'GAMMA',
    standardUnit: 'GAPI',
    acceptableUnits: ['GAPI', 'API'],
    aliases: ['CGR', 'HCGR'],
    minPhysical: 0,
    maxPhysical: 150,
    description: 'Gamma ray without uranium contribution',
  },
  POTA: {
    standardMnemonic: 'POTA',
    name: 'Potassium',
    category: 'GAMMA',
    standardUnit: 'PCT',
    acceptableUnits: ['PCT', '%', 'PERCENT'],
    aliases: ['HFK'],
    minPhysical: 0,
    maxPhysical: 6,
    description: 'Spectral gamma ray potassium',
  },
  THOR: {
    standardMnemonic: 'THOR',
    name: 'Thorium',
    category: 'GAMMA',
    standardUnit: 'PPM',
    acceptableUnits: ['PPM'],
    aliases: ['HTHO'],
    minPhysical: 0,
    maxPhysical: 30,
    description: 'Spectral gamma ray thorium',
  },
  URAN: {
    standardMnemonic: 'URAN',
    name: 'Uranium',
    category: 'GAMMA',
    standardUnit: 'PPM',
    acceptableUnits: ['PPM'],
    aliases: ['HURA'],
    minPhysical: 0,
    maxPhysical: 10,
    description: 'Spectral gamma ray uranium',
  },
  RHOB: {
    standardMnemonic: 'RHOB',
    name: 'Bulk Density',
    category: 'DENSITY',
    standardUnit: 'G/CC',
    acceptableUnits: ['G/CC', 'G/CM3', 'KGM3', 'KG/M3', 'KG/M^3', 'G/C3'],
    aliases: ['RHOB', 'DEN', 'RHOZ', 'BDEN', 'ZDEN', 'RHO', 'RHOB_CORR', 'RHO8'],
    minPhysical: 1.65,
    maxPhysical: 2.65,
    description: 'Formation bulk density log',
  },
  NPHI: {
    standardMnemonic: 'NPHI',
    name: 'Neutron Porosity',
    category: 'POROSITY',
    standardUnit: 'V/V',
    acceptableUnits: POROSITY_UNITS,
    aliases: ['NPHI', 'NEUT', 'CNL', 'NPOR', 'TNPH', 'PHIN', 'NPHI_LS', 'NPLC', 'NPR'],
    minPhysical: 0,
    maxPhysical: 0.6,
    description: 'Thermal neutron porosity log',
  },
  DT: {
    standardMnemonic: 'DT',
    name: 'Sonic Travel Time',
    category: 'SONIC',
    standardUnit: 'US/FT',
    acceptableUnits: ['US/F', 'US/FT', 'US/M', 'US/MET', 'US/MTR', 'US/METER', 'US/METRE'],
    aliases: ['DT', 'DTCO', 'AC', 'DTC', 'SONIC', 'DELTA_T', 'DTC1', 'DT35', 'BCSL'],
    minPhysical: 40.0,
    maxPhysical: 240.0,
    description: 'Compressional wave acoustic travel time',
  },
  RT: {
    standardMnemonic: 'RT',
    name: 'True Deep Resistivity',
    category: 'RESISTIVITY',
    standardUnit: 'OHMM',
    acceptableUnits: RES_UNITS,
    aliases: ['RT', 'ILD', 'LLD', 'RD', 'RES_DEEP', 'AT90', 'RDEP', 'HDRS', 'R40O', 'AO90'],
    minPhysical: 0.2,
    maxPhysical: 2000,
    description: 'Deep un-invaded formation resistivity',
  },
  RM: {
    standardMnemonic: 'RM',
    name: 'Medium Resistivity',
    category: 'RESISTIVITY',
    standardUnit: 'OHMM',
    acceptableUnits: RES_UNITS,
    aliases: ['RM', 'RMED', 'ILM', 'RES_MED', 'AT30', 'AT60', 'AO30', 'AO60'],
    minPhysical: 0.2,
    maxPhysical: 2000,
    description: 'Medium-depth formation resistivity',
  },
  LLS: {
    standardMnemonic: 'LLS',
    name: 'Shallow Resistivity',
    category: 'RESISTIVITY',
    standardUnit: 'OHMM',
    acceptableUnits: ['OHMM', 'OHM.M'],
    aliases: ['LLS', 'RS', 'RES_SHAL', 'AT10', 'AT20', 'RLA2', 'AO10', 'AO20'],
    minPhysical: 0.2,
    maxPhysical: 2000,
    description: 'Shallow invaded zone resistivity',
  },
  MSFL: {
    standardMnemonic: 'MSFL',
    name: 'Micro-spherical Focused Resistivity',
    category: 'RESISTIVITY',
    standardUnit: 'OHMM',
    acceptableUnits: ['OHMM', 'OHM.M'],
    aliases: ['MSFL', 'RXO', 'MICRO', 'RFOC', 'RMFL'],
    minPhysical: 0.2,
    maxPhysical: 2000,
    description: 'Flushed zone micro-resistivity',
  },
  CALI: {
    standardMnemonic: 'CALI',
    name: 'Caliper',
    category: 'CALIPER',
    standardUnit: 'IN',
    acceptableUnits: ['IN', 'INCH', 'INCHES', 'MM', 'CM', 'MILLIMETER', 'CENTIMETER'],
    aliases: ['CALI', 'CAL', 'HCAL', 'CALS', 'CALP', 'CLP', 'HDAR', 'CALX', 'CALY'],
    minPhysical: 6,
    maxPhysical: 16,
    description: 'Borehole diameter measurement log',
  },
  BS: {
    standardMnemonic: 'BS',
    name: 'Bit Size',
    category: 'CALIPER',
    standardUnit: 'IN',
    acceptableUnits: ['IN', 'INCH', 'INCHES', 'MM', 'CM'],
    aliases: ['BS', 'BIT', 'BITSIZE', 'BIT_SIZE'],
    minPhysical: 6,
    maxPhysical: 16,
    description: 'Drill bit diameter',
  },
  PEF: {
    standardMnemonic: 'PEF',
    name: 'Photoelectric Factor',
    category: 'OTHER',
    standardUnit: 'B/E',
    acceptableUnits: ['B/E', 'BARN/ELECTRON', 'B/ELECT', 'PE'],
    aliases: ['PEF', 'PE', 'PEFZ', 'PEFL', 'PEF8'],
    minPhysical: 0.5,
    maxPhysical: 15.0,
    description: 'Photoelectric absorption index log',
  },
  SP: {
    standardMnemonic: 'SP',
    name: 'Spontaneous Potential',
    category: 'POTENTIAL',
    standardUnit: 'MV',
    acceptableUnits: ['MV', 'MILLIVOLTS'],
    aliases: ['SP', 'SPC', 'SPO', 'SP_CORR'],
    minPhysical: -250,
    maxPhysical: 250,
    description: 'Spontaneous electrical potential log',
  },
  TEMP: {
    standardMnemonic: 'TEMP',
    name: 'Temperature',
    category: 'TEMPERATURE',
    standardUnit: 'DEGC',
    acceptableUnits: ['DEGC', 'C'],
    aliases: ['TEMP', 'TEMPERATURE', 'MTEM', 'TEMP_C'],
    minPhysical: 4.0,
    maxPhysical: 220.0,
    description: 'Borehole or formation temperature',
  },
};

// Ensure backward compatibility for lookups by DEPTH without duplicating entries in Object.values()
Object.defineProperty(STANDARD_CURVES, "DEPTH", {
  get() {
    return STANDARD_CURVES.DEPT;
  },
  enumerable: false,
  configurable: true,
});

/**
 * Loads the standard curve definitions from the Python backend (/api/standardisation/curves).
 * Clears and refills the STANDARD_CURVES object with returned curves.
 * Returns false and preserves the offline fallback list if the request fails.
 */
export async function loadStandardCurvesFromServer(): Promise<boolean> {
  try {
    const res = await fetch("/api/standardisation/curves", { cache: "no-store" });
    if (!res.ok) {
      return false;
    }
    const data = await res.json();
    if (!data || !Array.isArray(data.curves) || data.curves.length === 0) {
      return false;
    }

    for (const key of Object.keys(STANDARD_CURVES)) {
      delete STANDARD_CURVES[key];
    }

    for (const curve of data.curves as StandardCurveDef[]) {
      STANDARD_CURVES[curve.standardMnemonic] = curve;
    }

    if (STANDARD_CURVES.DEPT) {
      Object.defineProperty(STANDARD_CURVES, "DEPTH", {
        get() {
          return STANDARD_CURVES.DEPT;
        },
        enumerable: false,
        configurable: true,
      });
    }

    return true;
  } catch (err) {
    console.warn("Could not load standard curves from server, using fallback:", err);
    return false;
  }
}

export interface StandardisationResult {
  originalMnemonic: string;
  standardMnemonic: string;
  matchedName: string;
  confidence: number; // 0.0 to 1.0
  isAutoMatched: boolean;
  standardUnit: string;
  unitMismatch: boolean;
  category: string;
}

// LocalStorage keys for custom alias overrides
const CUSTOM_ALIASES_KEY = 'wellqc_custom_aliases_v2';
const LEGACY_CUSTOM_ALIASES_KEY = 'wellqc_custom_aliases';

// Runtime in-memory storage for custom aliases
let inMemoryCustomAliases: CustomAliasEntry[] = [];

/**
 * Returns stored custom aliases from runtime memory, browser storage, or legacy format migration.
 */
export function getCustomAliases(): CustomAliasEntry[] {
  if (inMemoryCustomAliases.length > 0) {
    return inMemoryCustomAliases;
  }

  if (typeof window === 'undefined') {
    return [];
  }

  try {
    const rawV2 = localStorage.getItem(CUSTOM_ALIASES_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (Array.isArray(parsed)) {
        inMemoryCustomAliases = parsed;
        return inMemoryCustomAliases;
      }
    }

    // Check and migrate legacy format Record<string, string[]>
    const legacyRaw = localStorage.getItem(LEGACY_CUSTOM_ALIASES_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as Record<string, string[]>;
      const migrated: CustomAliasEntry[] = [];
      for (const [curve, aliases] of Object.entries(legacy)) {
        if (Array.isArray(aliases)) {
          for (const alias of aliases) {
            migrated.push({
              id: `legacy-${curve}-${alias}`,
              alias: alias.trim().toUpperCase(),
              standardMnemonic: curve.trim().toUpperCase(),
              addedBy: "Legacy Analyst",
              addedAt: new Date().toISOString(),
            });
          }
        }
      }
      if (migrated.length > 0) {
        inMemoryCustomAliases = migrated;
        localStorage.setItem(CUSTOM_ALIASES_KEY, JSON.stringify(migrated));
        return inMemoryCustomAliases;
      }
    }
  } catch {
    // fallback
  }

  return inMemoryCustomAliases;
}

/**
 * Updates in-memory and client-side custom aliases
 */
export function setCustomAliases(entries: CustomAliasEntry[]): void {
  inMemoryCustomAliases = [...entries];
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(CUSTOM_ALIASES_KEY, JSON.stringify(entries));
    } catch {
      // ignore
    }
  }
}

export interface AliasValidationResult {
  valid: boolean;
  error?: string;
  mappedCurve?: string;
}

export const MAX_ALIAS_LENGTH = 255;

function curveLabel(mnemonic: string): string {
  const def = STANDARD_CURVES[mnemonic.toUpperCase()];
  return def ? `${def.name} (${def.standardMnemonic})` : mnemonic;
}

/**
 * Suggests a standard curve type from a LAS curve's unit (Item 39).
 */
export function suggestStandardCurveByUnit(unit: string): StandardCurveDef | null {
  const cleanUnit = (unit || "").trim().toUpperCase();
  if (!cleanUnit) return null;
  for (const [key, def] of Object.entries(STANDARD_CURVES)) {
    if (key === "DEPTH" && STANDARD_CURVES["DEPT"]) continue;
    if (def.category === "DEPTH") continue;
    if (
      def.standardUnit.toUpperCase() === cleanUnit ||
      def.acceptableUnits.some((u) => u.toUpperCase() === cleanUnit)
    ) {
      return def;
    }
  }
  return null;
}

/**
 * Validates whether a new or edited alias conflicts with ANY curve's alias list (built-in or custom).
 * Item 48: accepts any characters (trimmed, compared case-insensitively) up to 255 characters.
 * Item 47: returns plain, consistent refusal messages matching the backend.
 */
export function validateAliasForCurve(
  alias: string,
  targetCurve: string,
  editingAlias?: string,
  customAliasesList?: CustomAliasEntry[],
  currentUserId?: string
): AliasValidationResult {
  const rawTrimmed = (alias || "").trim();
  const cleanAlias = rawTrimmed.toUpperCase();
  const cleanTargetRaw = (targetCurve || "").trim().toUpperCase();
  const cleanTarget = cleanTargetRaw === "DEPTH" ? "DEPT" : cleanTargetRaw;

  if (!cleanAlias) {
    return { valid: false, error: "Type the curve name used in your LAS file." };
  }
  if (rawTrimmed.length > MAX_ALIAS_LENGTH) {
    return {
      valid: false,
      error: "That name is too long. Curve names can be up to 255 characters.",
    };
  }

  const cleanEditing = editingAlias?.trim().toUpperCase();

  // 1. Search every standard curve's standard mnemonic and built-in aliases
  for (const [key, def] of Object.entries(STANDARD_CURVES)) {
    if (key === "DEPTH" && STANDARD_CURVES["DEPT"]) continue;
    const curveMnem = def.standardMnemonic.toUpperCase();

    if (
      cleanAlias === curveMnem ||
      cleanAlias === key.toUpperCase() ||
      def.aliases.some((b) => b.trim().toUpperCase() === cleanAlias)
    ) {
      return {
        valid: false,
        error: `${rawTrimmed} is already recognised as ${curveLabel(def.standardMnemonic)}. You don't need to add it.`,
        mappedCurve: def.standardMnemonic,
      };
    }
  }

  // 2. Search every custom alias across all curves
  const customEntries = customAliasesList || getCustomAliases();
  for (const entry of customEntries) {
    const entryAlias = entry.alias.trim().toUpperCase();
    const entryCurve = entry.standardMnemonic.trim().toUpperCase();

    if (cleanEditing && entryAlias === cleanEditing && entryCurve === cleanTarget) {
      continue;
    }

    if (entryAlias === cleanAlias) {
      const label = curveLabel(entry.standardMnemonic);
      if (entryCurve !== cleanTarget) {
        return {
          valid: false,
          error: `${rawTrimmed} is already mapped to ${label}. Remove that mapping first if you want to change it.`,
          mappedCurve: entry.standardMnemonic,
        };
      }
      const who =
        currentUserId && entry.userId === currentUserId
          ? "by you"
          : `by ${entry.addedBy || "a colleague"}`;
      return {
        valid: false,
        error: `${rawTrimmed} is already mapped to ${label} ${who}.`,
        mappedCurve: entry.standardMnemonic,
      };
    }
  }

  return { valid: true };
}

export interface AddAliasResult {
  success: boolean;
  error?: string;
  mappedCurve?: string;
  entry?: CustomAliasEntry;
}

// Save custom aliases to storage with duplicate verification across all curves
export function addCustomAlias(
  standardMnemonic: string,
  newAlias: string,
  addedBy: string = "Petrophysicist"
): AddAliasResult {
  const cleanAlias = newAlias.trim().toUpperCase();
  const cleanMnem = standardMnemonic.trim().toUpperCase();

  const validation = validateAliasForCurve(cleanAlias, cleanMnem);
  if (!validation.valid) {
    return {
      success: false,
      error: validation.error,
      mappedCurve: validation.mappedCurve,
    };
  }

  const newEntry: CustomAliasEntry = {
    id: `alias_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    alias: cleanAlias,
    standardMnemonic: cleanMnem,
    addedBy,
    addedAt: new Date().toISOString(),
  };

  const current = getCustomAliases();
  const updated = [...current, newEntry];
  setCustomAliases(updated);

  return { success: true, entry: newEntry };
}

// Edit an existing custom alias with duplicate verification
export function editCustomAlias(
  standardMnemonic: string,
  oldAlias: string,
  newAlias: string
): AddAliasResult {
  const cleanOld = oldAlias.trim().toUpperCase();
  const cleanNew = newAlias.trim().toUpperCase();
  const cleanMnem = standardMnemonic.trim().toUpperCase();

  if (cleanOld === cleanNew) {
    const existing = getCustomAliases().find(
      (e) => e.standardMnemonic === cleanMnem && e.alias.toUpperCase() === cleanOld
    );
    return { success: true, entry: existing };
  }

  const validation = validateAliasForCurve(cleanNew, cleanMnem, cleanOld);
  if (!validation.valid) {
    return {
      success: false,
      error: validation.error,
      mappedCurve: validation.mappedCurve,
    };
  }

  const current = getCustomAliases();
  const index = current.findIndex(
    (e) => e.standardMnemonic === cleanMnem && e.alias.toUpperCase() === cleanOld
  );

  if (index === -1) {
    return { success: false, error: `Alias "${oldAlias}" not found under ${standardMnemonic}.` };
  }

  const updatedEntry: CustomAliasEntry = {
    ...current[index],
    alias: cleanNew,
    addedAt: new Date().toISOString(),
  };

  const updated = [...current];
  updated[index] = updatedEntry;
  setCustomAliases(updated);

  return { success: true, entry: updatedEntry };
}

// Remove an existing custom alias
export function removeCustomAlias(standardMnemonic: string, aliasToRemove: string): boolean {
  const cleanAlias = aliasToRemove.trim().toUpperCase();
  const cleanMnem = standardMnemonic.trim().toUpperCase();

  const current = getCustomAliases();
  const updated = current.filter(
    (e) => !(e.standardMnemonic === cleanMnem && e.alias.toUpperCase() === cleanAlias)
  );

  if (updated.length === current.length) {
    return false;
  }

  setCustomAliases(updated);
  return true;
}

/**
 * Updates the active upload session stored in localStorage with newly added aliases
 * and dispatches a global 'wellqc_alias_updated' window event.
 *
 * `reanalyzer` operates on data straight out of JSON.parse (session.parsedLAS),
 * which has no precise static type at this point in the code. Rather than
 * widening it to `unknown` (which would then reject any caller passing a
 * specifically-typed function, e.g. `(las: ParsedLAS) => QualityAnalysisResult`),
 * the parameter is generic: TypeScript infers T/R from whatever function the
 * caller actually passes, and no `any` is used anywhere.
 */
export async function updateActiveUploadWithNewAlias<T = unknown, R = unknown>(
  reanalyzer?: (parsed: T) => R | Promise<R>,
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    const raw = localStorage.getItem('wellqc_upload_workspace');
    if (!raw) return false;
    const session = JSON.parse(raw);
    if (!session || !session.parsedLAS) return false;

    if (typeof reanalyzer === 'function') {
      const res = reanalyzer(session.parsedLAS as T);
      session.qaResult = res instanceof Promise ? await res : res;
    }
    session.updatedAt = Date.now();
    localStorage.setItem('wellqc_upload_workspace', JSON.stringify(session));
    window.dispatchEvent(new CustomEvent('wellqc_alias_updated', { detail: { qaResult: session.qaResult } }));
    return true;
  } catch (err) {
    console.warn('Failed to update active upload workspace with alias:', err);
    return false;
  }
}

// Retrieve standard curve definitions merged with custom persistent aliases
export function getMergedStandardCurves(customList?: CustomAliasEntry[]): Record<string, StandardCurveDef> {
  const custom = customList || getCustomAliases();
  const merged: Record<string, StandardCurveDef> = {};

  for (const [key, def] of Object.entries(STANDARD_CURVES)) {
    if (key === "DEPTH" && STANDARD_CURVES["DEPT"]) continue;
    const curveCustom = custom.filter(
      (c) =>
        c.standardMnemonic.toUpperCase() === def.standardMnemonic.toUpperCase() ||
        c.standardMnemonic.toUpperCase() === key.toUpperCase()
    );
    const customAliases = curveCustom.map((c) => c.alias);
    const combinedAliases = Array.from(new Set([...def.aliases, ...customAliases]));
    merged[key] = {
      ...def,
      aliases: combinedAliases,
      customAliases: curveCustom,
    };
  }

  if (merged["DEPT"]) {
    Object.defineProperty(merged, "DEPTH", {
      get() {
        return merged["DEPT"];
      },
      enumerable: false,
      configurable: true,
    });
  }

  return merged;
}

/**
 * Standardises raw LAS curve mnemonics to petrophysical standard names
 */
export function standardiseMnemonic(
  rawMnemonic: string,
  rawUnit: string = '',
  customList?: CustomAliasEntry[]
): StandardisationResult {
  const cleanMnem = rawMnemonic.trim().toUpperCase();
  const cleanUnit = rawUnit.trim().toUpperCase();
  const curves = getMergedStandardCurves(customList);

  // Exact match against standard keys
  if (curves[cleanMnem]) {
    const std = curves[cleanMnem];
    return {
      originalMnemonic: rawMnemonic,
      standardMnemonic: std.standardMnemonic,
      matchedName: std.name,
      confidence: 1.0,
      isAutoMatched: true,
      standardUnit: std.standardUnit,
      unitMismatch: cleanUnit ? !std.acceptableUnits.includes(cleanUnit) : false,
      category: std.category,
    };
  }

  // Alias lookup matching
  for (const std of Object.values(curves)) {
    for (const alias of std.aliases) {
      if (cleanMnem === alias || cleanMnem.startsWith(alias) || alias.startsWith(cleanMnem)) {
        const confidence = cleanMnem === alias ? 0.95 : 0.82;
        return {
          originalMnemonic: rawMnemonic,
          standardMnemonic: std.standardMnemonic,
          matchedName: std.name,
          confidence,
          isAutoMatched: true,
          standardUnit: std.standardUnit,
          unitMismatch: cleanUnit ? !std.acceptableUnits.includes(cleanUnit) : false,
          category: std.category,
        };
      }
    }
  }

  // Fallback match for custom curves (e.g., TEMP, ROP, TORQ, CWD)
  return {
    originalMnemonic: rawMnemonic,
    standardMnemonic: cleanMnem,
    matchedName: `Custom Curve (${cleanMnem})`,
    confidence: 0.50,
    isAutoMatched: false,
    standardUnit: cleanUnit || 'UNKN',
    unitMismatch: false,
    category: 'OTHER',
  };
}
