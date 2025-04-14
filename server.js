const express = require('express');
const path = require('path');
const minecraftData = require('minecraft-data');
const semver = require('semver');

const app = express();
const port = 3000;

// --- Caching ---
// Simple cache to avoid reloading minecraft-data repeatedly for the same version
const mcDataCache = {};
function getMcData(version) {
    if (mcDataCache[version]) {
        return mcDataCache[version];
    }
    try {
        console.log(`[Cache] Loading minecraft-data for version: ${version}`);
        const data = minecraftData(version);
        if (data) {
             mcDataCache[version] = data; // Cache only if loading succeeds
             console.log(`[Cache] Successfully loaded and cached data for ${version}`);
        } else {
            console.error(`[Cache] minecraftData(${version}) returned null/undefined.`);
        }
        return data;
    } catch (err) {
        console.error(`[Cache] Error loading minecraft-data for version ${version}:`, err);
        // Don't cache errors, let it retry next time if needed
        return null; // Indicate failure
    }
}


// Serve static files from the 'public' directory
app.use(express.static(path.join(__dirname, 'public')));

// --- Helper Functions ---

// Fetches supported PC versions within the specified range.
// Uses minecraftData.supportedVersions directly as per api.md.
function getSupportedVersions(start = "1.0.0", end = "99.99.99") { // Default to a wide range if none provided
    // Make all versions X.Y.Z SemVer compliant
    let versionsSemVerCompliant = minecraftData.supportedVersions.pc.map(function (ver) {
        // example: 1.7 -> 1.7.0
        if (ver.split(".").length < 3 && ver.split(".").length > 1) ver = ver + ".0";
        return ver;
    });

    // Remove 0.30c.0 and snapshots
    versionsSemVerCompliant = versionsSemVerCompliant.filter(elem => elem !== "0.30c.0" && elem.includes(".") && !elem.includes("-"));

    // Filter and sort versions semantically
    const filteredVersions = versionsSemVerCompliant
        .filter(v => {
            try {
                // Use coerce for robustness against minor version format variations
                const sv = semver.coerce(start)?.version || start;
                const ev = semver.coerce(end)?.version || end;
                const vv = semver.coerce(v)?.version || v;
                // Ensure valid versions before comparison
                if (!sv || !ev || !vv) return false;
                // Use valid() to double check coercion didn't fail weirdly
                if (!semver.valid(sv) || !semver.valid(ev) || !semver.valid(vv)) return false;
                return semver.gte(vv, sv) && semver.lte(vv, ev);
            } catch (e) {
                console.warn(`Could not compare version: ${v} against range ${start}-${end}`, e);
                return false;
            }
        })
        .sort(semver.compare); // Sort chronologically

    // Return them to the "Minecraft" notation without the trailing .0 if needed
    const finalVersions = filteredVersions.map(function(version) {
        // Handle cases like '1.7' which became '1.7.0'
        const originalMcDataVersion = minecraftData.supportedVersions.pc.find(ov => ov + ".0" === version);
        if (originalMcDataVersion) return originalMcDataVersion;
        // Handle cases like '1.16.2' which were already fine
        if (minecraftData.supportedVersions.pc.includes(version)) return version;
        // Fallback (should ideally not be needed if logic above is sound)
        return version.endsWith(".0") ? version.slice(0, -2) : version;
    });

    return finalVersions;
}


/**
 * Retrieves the ID (hex string) and structure definition for a specific packet.
 */
function getPacketInfo(mcData, state, direction, packetName) {
    let packetId = null;
    let structure = null;
    let error = null;

    try {
        // 1. Validate mcData
        if (!mcData || typeof mcData !== 'object') {
            return { id: null, structure: null, error: "Invalid mcData object provided." };
        }
        // Use mcData.protocol structure (common in minecraft-data >= 1.8)
        // Need to adjust path depending on mcData version/structure potentially
        const protocolData = mcData.protocol || mcData; // Fallback for older mcData structures if needed

        // 2. Validate state and direction existence
        if (!protocolData[state]) {
            return { id: null, structure: null, error: `State '${state}' not found in protocol data.` };
        }
        if (!protocolData[state][direction]) {
            return { id: null, structure: null, error: `Direction '${direction}' not found for state '${state}'.` };
        }
        const directionData = protocolData[state][direction];
        if (!directionData.types || !directionData.types.packet) {
            // Some states might genuinely have no packets in a direction (e.g., handshake toClient)
            // Check if the mapping itself is missing or just empty
            if (directionData.types && !directionData.types.packet) {
                 return { id: null, structure: null, error: null }; // No packets defined, not an error per se
            }
            return { id: null, structure: null, error: `Packet type definitions missing for ${state}.${direction}` };
        }

        // 3. Find the main packet definition (which contains the mappings)
        const packetDefinitionContainer = directionData.types.packet;
        // Check for the typical ["container", [fields...]] structure
        if (!Array.isArray(packetDefinitionContainer) || packetDefinitionContainer.length < 2 || packetDefinitionContainer[0] !== 'container' || !Array.isArray(packetDefinitionContainer[1])) {
            return { id: null, structure: null, error: `Unexpected packet definition structure for ${state}.${direction}` };
        }
        const fields = packetDefinitionContainer[1];

        // 4. Find the ID mapping
        const nameFieldDefinition = fields.find(field => field.name === 'name');
        if (!nameFieldDefinition || !Array.isArray(nameFieldDefinition.type) || nameFieldDefinition.type.length < 2 || nameFieldDefinition.type[0] !== 'mapper' || !nameFieldDefinition.type[1].mappings) {
            // Attempt fallback: sometimes the structure is simpler like ['mapper', { mappings }] directly? (Less common now)
            if (Array.isArray(packetDefinitionContainer) && packetDefinitionContainer[0] === 'mapper' && packetDefinitionContainer[1]?.mappings) {
                 // Handle simpler direct mapper case if necessary (though unlikely for top 'packet')
                 console.warn(`[getPacketInfo] Using direct mapper fallback for ${state}.${direction}`);
                 const idMappingsFallback = packetDefinitionContainer[1].mappings;
                  for (const id in idMappingsFallback) {
                    if (idMappingsFallback[id] === packetName) {
                       packetId = id;
                       break;
                    }
                }
                 // If found, structure is likely just the packet ID itself (no params)
                 if (packetId) return { id: packetId, structure: 'void', error: null };
            }
            return { id: null, structure: null, error: `Could not find packet ID mappings ('name' field mapper) for ${state}.${direction}` };
        }
        const idMappings = nameFieldDefinition.type[1].mappings;

        // 5. Find the packet ID by looking up the name
        for (const id in idMappings) {
            if (idMappings[id] === packetName) {
                packetId = id;
                break;
            }
        }

        if (packetId === null) {
            // Packet name exists in mapping? Check case sensitivity? No, just not found.
            return { id: null, structure: null, error: `Packet name '${packetName}' not found in ID mappings for state '${state}', direction '${direction}'` };
        }

        // 6. Find the structure definition
        const paramsFieldDefinition = fields.find(field => field.name === 'params');
        if (!paramsFieldDefinition || !Array.isArray(paramsFieldDefinition.type) || paramsFieldDefinition.type.length < 2 || paramsFieldDefinition.type[0] !== 'switch' || !paramsFieldDefinition.type[1].fields) {
            // It's possible a packet exists but has no parameters (e.g., bundle_delimiter)
            // Check if the main container ONLY has the 'name' field
            if (fields.length === 1 && fields[0]?.name === 'name') {
                 return { id: packetId, structure: 'void', error: null };
            }
            return { id: packetId, structure: null, error: `Could not find packet parameter switch ('params' field) for ${state}.${direction}` };
        }
        const paramMappings = paramsFieldDefinition.type[1].fields;

        // Get the definition for this specific packet (can be type name string or inline definition)
        const structureDefinition = paramMappings[packetName];

        if (structureDefinition === undefined) {
             // Packet is in ID map, but not in params switch? Should be unlikely if mcData is consistent.
            return { id: packetId, structure: null, error: `Packet '${packetName}' found in ID map but not in parameter switch for ${state}.${direction}` };
        } else if (structureDefinition === 'void') {
            structure = 'void'; // Explicitly handle void
        } else if (typeof structureDefinition === 'string') {
            // It's a type name, look it up
            const structureTypeName = structureDefinition;
            structure = directionData.types[structureTypeName]; // Check local types first
            if (structure === undefined) {
                structure = mcData.types[structureTypeName]; // Fallback to global types
                if (structure === undefined) {
                    return { id: packetId, structure: null, error: `Structure definition for type '${structureTypeName}' (packet '${packetName}') not found in ${state}.${direction}.types or global types.` };
                }
            }
        } else {
            // It's an inline definition (object or array)
            structure = structureDefinition;
        }

    } catch (e) {
        console.error(`Error in getPacketInfo (${state}/${direction}/${packetName}):`, e);
        error = `An unexpected error occurred while getting packet info: ${e.message}`;
    }

    return { id: packetId, structure: structure, error: error };
}


// --- API Endpoints ---

app.get('/api/versions', (req, res) => {
    try {
        // Provide a default wide range to getSupportedVersions if needed
        const versions = getSupportedVersions(); // Uses defaults inside
        res.json(versions);
    } catch (err) {
        console.error("Error fetching supported versions:", err);
        res.status(500).json({ error: 'Failed to load supported versions list' });
    }
});

app.get('/api/packets', (req, res) => {
    const { version, state, direction } = req.query;
    console.log(`[/api/packets] Request received for: version=${version}, state=${state}, direction=${direction}`);

    if (!version || !state || !direction) {
        console.error('[/api/packets] Missing query parameters');
        return res.status(400).json({ error: 'Missing query parameters: version, state, direction' });
    }

    try {
        const mcData = getMcData(version); // Use cache/loader

        if (!mcData) {
             console.error(`[/api/packets] Failed to load mcData for version ${version} from cache/loader.`);
             return res.status(404).json({ error: `Could not load data for Minecraft version ${version}. It might be unsupported or an error occurred.` });
         }

        const protocolData = mcData.protocol || mcData; // Adjust for potential structure differences

        // **Robust checks for navigating the protocol structure**
        if (!protocolData[state]) {
             console.warn(`[/api/packets] State '${state}' not found for version ${version}`);
             return res.json([]); // Return empty list if state doesn't exist
         }
         if (!protocolData[state][direction]) {
              console.warn(`[/api/packets] Direction '${direction}' not found for state '${state}' in version ${version}`);
             return res.json([]); // Return empty list
         }
        const directionData = protocolData[state][direction];
         if (!directionData.types || !directionData.types.packet) {
              console.warn(`[/api/packets] Packet type definitions missing for ${version}/${state}/${direction}`);
             return res.json([]); // Return empty list
         }

        console.log(`[/api/packets] Protocol branch found for ${version}/${state}/${direction}`);
        const mainPacketType = directionData.types.packet;
        let packetNames = [];
        let mapperFound = false;

        // Check for ["container", [fields...]] structure
        if (Array.isArray(mainPacketType) && mainPacketType.length === 2 && mainPacketType[0] === 'container' && Array.isArray(mainPacketType[1])) {
            console.log("[/api/packets] Found main 'packet' type definition with expected container structure.");
            const fieldDefinitions = mainPacketType[1];

            // Try finding the 'name' mapper
            const nameFieldDefinition = fieldDefinitions.find(field => field.name === 'name');
            const nameMapper = nameFieldDefinition?.type?.[0] === 'mapper' ? nameFieldDefinition.type[1] : null;

            if (nameMapper?.mappings) {
                console.log("[/api/packets] Found mapper in 'name' field.");
                packetNames = Object.values(nameMapper.mappings);
                mapperFound = true;
            } else {
                console.log("[/api/packets] 'name' field mapper not found or invalid. Checking 'params' switch fallback.");
                // Fallback: Use keys from the 'params' switch
                const paramsFieldDefinition = fieldDefinitions.find(field => field.name === 'params');
                const paramsSwitch = paramsFieldDefinition?.type?.[0] === 'switch' ? paramsFieldDefinition.type[1] : null;
                if (paramsSwitch?.fields) {
                    console.log("[/api/packets] Fallback SUCCEEDED: Using keys from 'params' switch.");
                    packetNames = Object.keys(paramsSwitch.fields);
                    mapperFound = true;
                } else {
                    console.log("[/api/packets] Fallback FAILED: 'params' switch not found or invalid.");
                }
            }
        }
        // Add fallback for direct mapper if container check fails (less common)
        else if (Array.isArray(mainPacketType) && mainPacketType[0] === 'mapper' && mainPacketType[1]?.mappings) {
             console.warn(`[/api/packets] Using direct mapper structure fallback for ${version}/${state}/${direction}`);
             packetNames = Object.values(mainPacketType[1].mappings);
             mapperFound = true;
        }
         else {
             console.warn(`[/api/packets] Main 'packet' type definition for ${version}/${state}/${direction} does not match expected structures.`);
             console.warn("[/api/packets] Actual structure:", JSON.stringify(mainPacketType));
         }


        if (!mapperFound && packetNames.length === 0) { // Ensure we don't log warning if fallback worked
            console.warn(`[/api/packets] Could not extract packet names for ${version}/${state}/${direction}`);
        } else {
            console.log(`[/api/packets] Extracted ${packetNames.length} packet names.`);
        }

        res.json(packetNames.sort());

    } catch (err) {
        console.error(`[/api/packets] Error processing ${version}/${state}/${direction}:`, err);
        // Check if the error is specifically about an unsupported version
        if (err.message && err.message.toLowerCase().includes('unsupported minecraft version')) {
             res.status(404).json({ error: `Minecraft version ${version} is not supported by the minecraft-data library.` });
        } else {
            res.status(500).json({ error: `Failed to load or process packet list for version ${version}: ${err.message || err}` });
        }
    }
});

app.get('/api/compare', (req, res) => {
    const { startVersion, endVersion, state, direction, packetName } = req.query;
     console.log(`[/api/compare] Request: ${startVersion} -> ${endVersion}, ${state}/${direction}, packet: ${packetName}`); // Log request

    if (!startVersion || !endVersion || !state || !direction || !packetName) {
         console.error('[/api/compare] Missing query parameters');
        return res.status(400).json({ error: 'Missing query parameters: startVersion, endVersion, state, direction, packetName' });
    }

    try {
        // Version sanity check (use coerce for robustness)
        const svCoerced = semver.coerce(startVersion);
        const evCoerced = semver.coerce(endVersion);
        if (!svCoerced || !evCoerced) {
             console.error(`[/api/compare] Invalid version format: start=${startVersion}, end=${endVersion}`);
             return res.status(400).json({ error: 'Invalid version format provided.' });
        }
        if (semver.compare(svCoerced.version, evCoerced.version) > 0) {
             console.error(`[/api/compare] Start version ${startVersion} > end version ${endVersion}`);
             return res.status(400).json({ error: 'Start version cannot be greater than end version.' });
        }

        // Get the list of actual versions to check based on support
        const versionsToCompare = getSupportedVersions(startVersion, endVersion);
        console.log(`[/api/compare] Versions to compare after filtering: [${versionsToCompare.join(', ')}]`);
        if (versionsToCompare.length === 0) {
             console.log('[/api/compare] No supported versions found in the range.');
            return res.json({ results: [], message: 'No supported versions found in the specified range.' });
        }

        let comparisonResults = [];
        let currentGroup = null;

        for (const version of versionsToCompare) {
             console.log(`[/api/compare] Processing version: ${version}`);
            let mcDataForVersion = null;
            let info = { id: null, structure: null, error: null };
            let protocolVersion;

            try {
                mcDataForVersion = getMcData(version); // Use cached loader
                if (!mcDataForVersion) {
                     console.warn(`[/api/compare] Failed to load mcData for ${version}, skipping comparison for this version.`);
                     info.error = `Failed to load data for version ${version}.`;
                     // Treat as if packet doesn't exist for grouping purposes below
                } else {
                    info = getPacketInfo(mcDataForVersion, state, direction, packetName);
                    console.log(`[/api/compare]   -> Result for ${version}: ID=${info.id}, Structure? ${!!info.structure}, Error? ${info.error || 'No'}`);
                    protocolVersion = mcDataForVersion.version.version;
                }
            } catch (loadErr) {
                console.error(`[/api/compare] Error loading data or getting packet info for ${version}:`, loadErr);
                info.error = `Error processing version ${version}: ${loadErr.message}`;
                 // Treat as if packet doesn't exist for grouping purposes below
            }


            // Stringify for reliable comparison
            // Use 'undefined' string marker if null to differentiate from JSON "null" string
            const currentIdStr = info.id !== null ? String(info.id) : 'undefined';
            const currentStructureStr = info.structure !== null ? JSON.stringify(info.structure) : 'undefined';

            // Packet exists if ID or structure is found (even if there was an error getting structure)
            // OR if the *only* reason we failed was the data load error for this specific version
            const packetMaybeExists = info.id !== null || info.structure !== null || (info.error && info.error.startsWith('Failed to load data'));


            if (!currentGroup) {
                // Start a new group *only if* the packet seems to exist in this version
                 if (packetMaybeExists && !info.error?.startsWith('Failed to load data')) { // Don't start group on a version load failure
                    console.log(`[/api/compare]     Starting new group with ${version}`);
                    currentGroup = {
                        startVersion: version,
                        endVersion: version,
                        startProtocolVersion: protocolVersion,
                        endProtocolVersion: protocolVersion,
                        id: info.id,
                        structure: info.structure,
                        idStr: currentIdStr,
                        structureStr: currentStructureStr,
                        error: info.error // Store potential errors *within* the packet definition
                    };
                 } else {
                     console.log(`[/api/compare]     Packet not found or data load failed for ${version}, not starting group.`);
                 }
            } else {
                // We are in a group. Does the current version match?
                const matchesGroup = (currentGroup.idStr === currentIdStr && currentGroup.structureStr === currentStructureStr);

                if (packetMaybeExists && matchesGroup && !info.error?.startsWith('Failed to load data')) {
                    // Packet exists and matches: Extend the current group
                    console.log(`[/api/compare]     Extending group to ${version}`);
                    currentGroup.endVersion = version;
                    currentGroup.endProtocolVersion = protocolVersion;
                    // Keep the first non-null *packet definition* error encountered in the group
                    if (!currentGroup.error && info.error) {
                        currentGroup.error = info.error;
                    }
                } else {
                    // Packet doesn't exist OR it exists but changed OR data failed to load: End previous group
                     console.log(`[/api/compare]     Ending group ${currentGroup.startVersion}-${currentGroup.endVersion}. Reason: ${!packetMaybeExists ? 'Packet Not Found/Load Failed' : 'Definition Changed'}`);
                     comparisonResults.push({...currentGroup}); // Push a copy

                    // Start a new group if the packet exists in the *current* version and data loaded
                     if (packetMaybeExists && !info.error?.startsWith('Failed to load data')) {
                         console.log(`[/api/compare]     Starting new group with ${version} after change/gap.`);
                        currentGroup = {
                            startVersion: version,
                            endVersion: version,
                            startProtocolVersion: protocolVersion,
                            endProtocolVersion: protocolVersion,
                            id: info.id,
                            structure: info.structure,
                            idStr: currentIdStr,
                            structureStr: currentStructureStr,
                            error: info.error
                        };
                     } else {
                          console.log(`[/api/compare]     Not starting new group for ${version} after change/gap (Packet Not Found/Load Failed).`);
                         currentGroup = null; // Reset group
                     }
                }
            }
        }

        // Add the last group if it exists
        if (currentGroup) {
            console.log(`[/api/compare] Adding final group ${currentGroup.startVersion}-${currentGroup.endVersion}`);
            comparisonResults.push({...currentGroup});
        }

        // Add difference markers by comparing adjacent groups
        for(let i = 1; i < comparisonResults.length; i++) {
            comparisonResults[i].diff = {};
             // Compare the stringified versions used for grouping
            if (comparisonResults[i].idStr !== comparisonResults[i-1].idStr) {
                comparisonResults[i].diff.idChanged = true;
            }
             if (comparisonResults[i].structureStr !== comparisonResults[i-1].structureStr) {
                comparisonResults[i].diff.structureChanged = true;
            }
            // Also mark if an error appeared/disappeared within the group
            if (!!comparisonResults[i].error !== !!comparisonResults[i-1].error) {
                 comparisonResults[i].diff.errorChanged = true;
            } else if (comparisonResults[i].error && comparisonResults[i-1].error && comparisonResults[i].error !== comparisonResults[i-1].error) {
                  comparisonResults[i].diff.errorChanged = true; // Different error messages
            }
        }

         // Handle case where no packet was found in the entire range
         if (comparisonResults.length === 0) {
              console.log(`[/api/compare] Packet "${packetName}" not found in any version in the range.`);
             return res.json({ results: [], message: `Packet "${packetName}" was not found or data failed to load in any supported version within the range ${startVersion} - ${endVersion} for ${state}/${direction}.` });
         }

        console.log(`[/api/compare] Comparison finished. Found ${comparisonResults.length} groups.`);
        res.json({ results: comparisonResults });

    } catch (err) {
        console.error('[/api/compare] Uncaught Comparison Error:', err);
        res.status(500).json({ error: `An internal error occurred during comparison: ${err.message}` });
    }
});


// --- Serve the main HTML page ---
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(port, () => {
    console.log(`Minecraft Protocol Diff Tool listening at http://localhost:${port}`);
    // Pre-cache latest version on startup? Optional.
    // getMcData(minecraftData.supportedVersions.pc[minecraftData.supportedVersions.pc.length - 1]);
});