const startVersionSelect = document.getElementById('startVersion');
const endVersionSelect = document.getElementById('endVersion');
const stateSelect = document.getElementById('state');
const directionSelect = document.getElementById('direction');
const packetNameSelect = document.getElementById('packetName');
const compareBtn = document.getElementById('compareBtn');
const resultsDiv = document.getElementById('results');
const statusDiv = document.getElementById('status');

// --- Initialization ---

async function fetchVersions() {
    try {
        const response = await fetch('/api/versions');
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
        const versions = await response.json();

        versions.forEach(v => {
            const startOpt = document.createElement('option');
            startOpt.value = v;
            startOpt.textContent = v;
            startVersionSelect.appendChild(startOpt);

            const endOpt = document.createElement('option');
            endOpt.value = v;
            endOpt.textContent = v;
            endVersionSelect.appendChild(endOpt);
        });

        // Set defaults (e.g., first and last)
        if (versions.length > 0) {
            startVersionSelect.value = versions[0];
            endVersionSelect.value = versions[versions.length - 1];
        }
        updatePacketList(); // Initial packet list load

    } catch (error) {
        setStatus(`Error loading versions: ${error.message}`, true);
        console.error("Fetch versions error:", error);
    }
}

// --- Dynamic Packet List ---

let packetFetchController = null; // To abort previous fetches

async function updatePacketList() {
    const version = endVersionSelect.value; // Use end version to get latest packets
    const state = stateSelect.value;
    const direction = directionSelect.value;

    if (!version || !state || !direction) return;

    packetNameSelect.innerHTML = '<option value="">Loading...</option>';
    packetNameSelect.disabled = true;
    compareBtn.disabled = true;

    // Abort previous fetch if still running
    if (packetFetchController) {
        packetFetchController.abort();
    }
    packetFetchController = new AbortController();
    const signal = packetFetchController.signal;

    try {
        const response = await fetch(`/api/packets?version=${version}&state=${state}&direction=${direction}`, { signal });

        if (!response.ok) {
             // Check if aborted
            if (signal.aborted) {
                console.log('Packet fetch aborted');
                return;
            }
            throw new Error(`HTTP error! status: ${response.status}`);
        }

        const packetNames = await response.json();

        packetNameSelect.innerHTML = ''; // Clear loading/previous options

        if (packetNames.length === 0) {
            packetNameSelect.innerHTML = '<option value="">-- No packets found --</option>';
             setStatus('');
        } else {
            packetNames.forEach(name => {
                const opt = document.createElement('option');
                opt.value = name;
                opt.textContent = name;
                packetNameSelect.appendChild(opt);
            });
            packetNameSelect.disabled = false;
            compareBtn.disabled = false;
             setStatus('');
        }

    } catch (error) {
         if (signal.aborted) {
             console.log('Packet fetch aborted');
             return;
         }
        setStatus(`Error loading packets: ${error.message}`, true);
        packetNameSelect.innerHTML = '<option value="">-- Error Loading --</option>';
        console.error("Fetch packets error:", error);
    } finally {
         packetFetchController = null; // Clear controller
    }
}

// --- Comparison Logic ---

function setStatus(message, isError = false) {
    statusDiv.textContent = message;
    statusDiv.className = isError ? 'error' : 'info';
}

// --- Helper to format field types for display ---
function formatFieldType(typeDefinition) {
    if (typeof typeDefinition === 'string') {
        return typeDefinition; // Simple type like "varint", "string"
    } else if (Array.isArray(typeDefinition)) {
        const baseType = typeDefinition[0];
        let details = '';
        // Add more details for common complex types if desired
        if (typeDefinition.length > 1) {
            if (baseType === 'option' || baseType === 'array') {
                // Recursively format the inner type for option/array
                const innerTypeFormatted = formatFieldType(typeDefinition[1]);
                details = `<${innerTypeFormatted}>`; // Use HTML entities for < >
            } else if (baseType === 'container' && Array.isArray(typeDefinition[1])) {
                 details = ` [${typeDefinition[1].length} fields]`; // Show field count for containers
            } else if (baseType === 'switch' || baseType === 'mapper') {
                details = ' { ... }'; // Indicate complex mapping/switching
            } else if (baseType === 'buffer' && typeof typeDefinition[1]?.countType === 'string') {
                 details = ` (count: ${typeDefinition[1].countType})`;
            } else if (baseType === 'pstring' && typeof typeDefinition[1]?.countType === 'string') {
                 details = ` (count: ${typeDefinition[1].countType})`;
            } else if (baseType === 'bitfield' && Array.isArray(typeDefinition[1])) {
                 details = ` [${typeDefinition[1].length} flags]`;
            }
            // Add more formatting rules as needed for other types
        }
        return `${baseType}${details}`;
    } else if (typeof typeDefinition === 'object' && typeDefinition !== null) {
        // Handle rare cases where type might be an inline object (though usually it's ['container', fields])
         return '(Inline Object Definition)';
    }
    return '(Unknown Type Format)';
}


function renderResults(data) {
    resultsDiv.innerHTML = ''; // Clear previous results
    setStatus(data.message || ''); // Display any top-level message

    if (!data.results || data.results.length === 0) {
        if (!data.message) setStatus('No comparison data found for this packet in the selected range.');
        return;
    }

    data.results.forEach(group => {
        const groupDiv = document.createElement('div');
        groupDiv.className = 'result-group';
        // Keep group border highlight if anything changed
        if (group.diff?.structureChanged || group.diff?.idChanged || group.diff?.errorChanged) {
            groupDiv.classList.add('diff-highlight-group');
        }

        const header = document.createElement('h3');
        // Format header text (keep existing logic)
        let versionText = `Versions: ${group.startVersion}`;
        if (group.startVersion !== group.endVersion) { versionText += ` - ${group.endVersion}`; }
        const startPV = group.startProtocolVersion; const endPV = group.endProtocolVersion;
        if (typeof startPV === 'number' && typeof endPV === 'number') {
             if (group.startVersion === group.endVersion || startPV === endPV) { versionText += ` (p${startPV})`; }
             else { versionText += ` (p${startPV} - p${endPV})`; }
        } else if (typeof startPV === 'number') { versionText += ` (p${startPV})`; }
        else if (typeof endPV === 'number') { versionText += ` (p${endPV})`; }
        header.textContent = versionText;
        groupDiv.appendChild(header);

        // Display Packet ID (highlight only if changed)
        const idParagraph = document.createElement('p');
        idParagraph.innerHTML = `<strong>Packet ID:</strong> <span class="${group.diff?.idChanged ? 'diff-highlight-inline' : ''}">${group.id !== null ? group.id : '(Not Found)'}</span>`; // Use specific class for inline
        groupDiv.appendChild(idParagraph);

        // --- Structure Table ---
        // REMOVE the field-table-container highlighting
        // const fieldTableContainer = document.createElement('div');
        // fieldTableContainer.className = 'field-table-container';
        // if (group.diff?.structureChanged) { fieldTableContainer.classList.add('diff-highlight'); } // REMOVED

        const fieldTable = document.createElement('table');
        fieldTable.className = 'field-table';

        const thead = fieldTable.createTHead();
        const headerRow = thead.insertRow();
        headerRow.insertCell().outerHTML = '<th>Field Name</th>';
        headerRow.insertCell().outerHTML = '<th>Field Type</th>';
        const tbody = fieldTable.createTBody();

        let hasFields = false;
        const fieldDiffs = group.diff?.fieldDiffs; // Get detailed field diffs

        if (group.structure === 'void') {
            const row = tbody.insertRow();
            const cell = row.insertCell(); cell.colSpan = 2; cell.textContent = '(No Fields)';
            hasFields = true;
        } else if (Array.isArray(group.structure) && group.structure[0] === 'container' && Array.isArray(group.structure[1])) {
            const fields = group.structure[1];
            if (fields.length === 0) {
                const row = tbody.insertRow();
                const cell = row.insertCell(); cell.colSpan = 2; cell.textContent = '(Empty Container)';
                hasFields = true;
            } else {
                fields.forEach((field, index) => { // Add index for anonymous fields
                    if (!field) return; // Skip if field definition is null/undefined

                    const row = tbody.insertRow(); // Create the row for this field
                    const nameCell = row.insertCell();
                    const typeCell = row.insertCell();

                    const isAnonymous = !!field.anon;
                    const fieldName = isAnonymous ? `(Anonymous Index ${index})` : (field.name || '(No Name)'); // Use consistent identifier

                    nameCell.textContent = fieldName;
                    typeCell.innerHTML = formatFieldType(field.type);

                    // *** Apply highlighting to the ROW based on fieldDiffs ***
                    if (fieldDiffs) {
                        if (fieldDiffs.changed?.includes(fieldName)) {
                            row.classList.add('field-diff-changed'); // Highlight row if field type changed
                        } else if (fieldDiffs.added?.includes(fieldName)) {
                            row.classList.add('field-diff-added'); // Highlight row if field was added
                        }
                        // Optionally handle removed fields here if desired (e.g., add placeholder rows)
                    }

                    hasFields = true;
                });

                // Optionally: Add rows for fields that were *removed* compared to the previous group
                if (fieldDiffs?.removed?.length > 0) {
                     fieldDiffs.removed.forEach(removedFieldName => {
                         const row = tbody.insertRow();
                         row.classList.add('field-diff-removed');
                         row.insertCell().textContent = removedFieldName;
                         row.insertCell().textContent = '(Removed)';
                     });
                     // Ensure table is considered to have fields even if only removed ones are shown
                     if (!hasFields && fieldDiffs.removed.length > 0) hasFields = true;
                }


            }
        } else if (group.structure !== null) {
            // Handle non-container structures (highlight the single row if structure changed)
            const row = tbody.insertRow();
            if (group.diff?.structureChanged) { // Highlight if the whole non-container structure changed
                 row.classList.add('field-diff-changed');
            }
            row.insertCell().textContent = '(Packet Body)';
            row.insertCell().innerHTML = formatFieldType(group.structure);
            hasFields = true;
        }

        // Only append the table if it has content
        if (hasFields) {
            // Append table directly, not the container
            groupDiv.appendChild(fieldTable);
        } else if (!group.error) {
            const noStructureP = document.createElement('p');
            noStructureP.textContent = '(Structure definition not found or packet does not exist in this range)';
            groupDiv.appendChild(noStructureP);
        }


        // Error Row (highlight only if error changed)
        if (group.error) {
            const errorDiv = document.createElement('div');
            errorDiv.className = 'packet-error';
            if (group.diff?.errorChanged) {
                errorDiv.classList.add('diff-highlight'); // Use general highlight for the error div
            }
            errorDiv.innerHTML = `<strong>Note:</strong> ${group.error}`;
            groupDiv.appendChild(errorDiv);
        }

        resultsDiv.appendChild(groupDiv);
    });
}


async function handleCompare() {
    const startVersion = startVersionSelect.value;
    const endVersion = endVersionSelect.value;
    const state = stateSelect.value;
    const direction = directionSelect.value;
    const packetName = packetNameSelect.value;

    if (!packetName) {
        setStatus('Please select a packet name.', true);
        return;
    }


    setStatus('Comparing...');
    resultsDiv.innerHTML = ''; // Clear previous
    compareBtn.disabled = true; // Disable button during fetch

    try {
        const params = new URLSearchParams({
            startVersion,
            endVersion,
            state,
            direction,
            packetName
        });
        const response = await fetch(`/api/compare?${params.toString()}`);
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

        const data = await response.json();
        renderResults(data);

    } catch (error) {
        setStatus(`Error during comparison: ${error.message}`, true);
        console.error("Compare error:", error);
    } finally {
        compareBtn.disabled = false; // Re-enable button
         if (statusDiv.textContent === 'Comparing...') {
             setStatus(''); // Clear "Comparing..." if no other status was set
         }
    }
}


// --- Event Listeners ---

startVersionSelect.addEventListener('change', updatePacketList); // Or just use endVersionSelect change?
endVersionSelect.addEventListener('change', updatePacketList);
stateSelect.addEventListener('change', updatePacketList);
directionSelect.addEventListener('change', updatePacketList);
compareBtn.addEventListener('click', handleCompare);

// --- Initial Load ---
fetchVersions(); // Start loading versions when the page loads