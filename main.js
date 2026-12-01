import { GeoLocation, feetToMeters, metersToFeet, moveAlongBearing, distanceBetweenLocations, bearingBetweenLocations } from "./geo.js";
import { saveLandingScatter, saveFlightScatter, saveGroundPaths } from "./kml.js";
import { LaunchTimeData, LaunchSimulationData, LaunchLocationData } from "./launch.js";
import { WeathercockWindData } from "./wind.js";
import { getOpenMeteoWindPredictionData } from "./wind.js";
import { getHourColor } from "./map_colors.js";

import { driftSimulation } from './drift_simulation.js';
import { RocketBase, RocketApogee, RocketWeathercocking } from './rocket.js';

const defaultMapApiKey = 'YOUR_API_KEY';
const googleMapApiKey = defaultMapApiKey;

// Declare some ID strings so they do not have to be in-line everywhere
const waiverLatitudeId = 'waiver_latitude';
const waiverLongitudeId = 'waiver_longitude';
const waiverRadiusId = 'waiver_radius';
const waiverAltitudeId = 'waiver_altitude';

// Launch site input elements
const launchSiteNameElement = document.getElementById('launch_site_name');
const launchSiteLatitudeElement = document.getElementById('launch_site_latitude');
const launchSiteLongitudeElement = document.getElementById('launch_site_longitude');
const waiverLatitudeElement = document.getElementById(waiverLatitudeId);
const waiverLongitudeElement = document.getElementById(waiverLongitudeId);
const waiverRadiusElement = document.getElementById(waiverRadiusId);
const waiverAltitudeElement = document.getElementById(waiverAltitudeId);

// Launch time input elements
const launchDateElement = document.getElementById('launch_date');
const startTimeElement = document.getElementById('start_time');
const endTimeElement = document.getElementById('end_time');
const apogeeAltitudeElement = document.getElementById('launch_apogee');
const dualDeployElement = document.getElementById('dual_deploy');
const mainDescentRateElement = document.getElementById('decent_rate_main');
const mainEventAltitudeElement = document.getElementById('main_event_altitude');
const drogueDecentRateElement = document.getElementById('decent_rate_drogue');

// Launch site buttons
const launchSiteSelector = document.getElementById('select_launch_site');
const launchSiteCancelButton = document.getElementById('btn_site_cancel');
const launchSiteSaveButton = document.getElementById('btn_site_save');
const launchSiteEditButton = document.getElementById('btn_site_edit');
const launchSiteNewButton = document.getElementById('btn_site_new');
const launchSiteDeleteButton = document.getElementById('btn_site_delete');

// Weathercock input elements
const applyWeathercockingElement = document.getElementById('apply_weathercocking')
const weathercockDataElement = document.getElementById('weathercock_data')

// Button elements
const calculateDriftButton = document.getElementById('btn_calculate_drift');
const saveLandingPlotsButton = document.getElementById('btn_save_landing_plot');
const saveFlightPlotsButton = document.getElementById('btn_save_flight_plot');
const saveGroundPathsButton = document.getElementById('btn_save_ground_paths');

// Drift result display elements
const staticMapImage = document.getElementById('img_static_map');
const driftResultDiv = document.getElementById('drift_result_div');
const driftResultTable = document.getElementById('drift_result_table');
const statusDisplayElement = document.getElementById('status_display');

// Hold an instance of a db object for us to store the IndexedDB data in
let dbLaunchSites = null;

/** @type {Array.<LaunchSimulationData>} Stores the results of wind drift calculations for writing to a KML file later. */ 
let launchSimulationList = [];

var launchSiteNames = [];


const LaunchSiteStatus = Object.freeze({
    NOSAVES: 0,
    CREATING: 1,
    EDITING: 2,
    INACTIVE: 3
});
var currentLaunchSiteStatus = LaunchSiteStatus.NOSAVES;

// Values used to limit forecast requests
const secondsInDay = 86400000;
const maxDaysFutureOpenMeteo = 15;

/**
 * Stores details about the rocket launch event provided by the user.
 * @type {LaunchLocationData}
 */
let launchLocationDetails = null;

/**
 * Stores details about the rocket defined by the user.
 * Which type of object derived from RocketBase is instantiated depends on the provided data.
 * @type {RocketBase}
 */
let rocketDetails = null;

/**
 * Convert the proviced hour value (0-23) into a time input element compatible string.
 * @param {number} hour - The hour value to be converted.
 * @returns {string} String compatible with a time input element.
 */
function convertHourForTimeInput(hour) {
    let convertedHour = '';

    if (isNaN(hour) || hour > 23) {
        convertedHour = '00:00';
    } else if (hour < 10) {
        convertedHour = `0${hour}:00`;
    } else {
        convertedHour = `${hour}:00`;
    }

    return convertedHour;
}

/**
 * Update the value stored and displayed in the launch start time field.
 * @param {number} startHour - The new start hour for the launch.
 * @throws {TypeError} Invalid start hour value.
 */
function setStartTimeValue(startHour) {
    if (null === startTimeElement)
        return;

    if (isNaN(startHour))
        throw new TypeError(`Invalid start hour: ${startHour}.`);

    startTimeElement.value = convertHourForTimeInput(startHour);
}

/**
 * Update the value stored and displayed in the launch end time field.
 * @param {number} endHour - The new end hour for the launch.
 * @throws {TypeError} Invalid end hour value.
 */
function setEndTimeValue(endHour) {
    if (null === endTimeElement)
        return;

    if (isNaN(endHour))
        throw new TypeError(`Invalid end hour: ${endHour}.`);

    endTimeElement.value = convertHourForTimeInput(endHour);
}

/**
 * Create an object containing a launch site location based on the current UI data.
 * @returns {GeoLocation} Coordinates of launch site if successful. Otherwise returns null.
 */
function getLaunchSiteLocation() {
    const latitude = parseFloat(launchSiteLatitudeElement.value);
    if (isNaN(latitude)) {
        return null;
    } else if ((latitude > 90.0) || (latitude < -90.0)) {
        return null;
    }

    const longitude = parseFloat(launchSiteLongitudeElement.value);
    if (isNaN(longitude)) {
        return null;
    } else if ((longitude > 180.0) || (longitude < -180.0)) {
        return null;
    }

    return new GeoLocation(latitude, longitude);
}

/* Helper to reset all elements associated with the launch site selector. */
function clearLaunchSiteSelector() {
    launchSiteNames = [];

    while (launchSiteSelector.options.length > 0) {
        launchSiteSelector.remove(launchSiteSelector.options.length - 1);
    }
}

/**
 * Check if the provided string contains a valid numeric value.
 * @param {string} str - String to be tested.
 * @returns {boolean} True if the string can be converted into a number. False otherwise.
 */
function isNumeric(str) {
    if (typeof str != 'string') {
        return false;
    }

    // Use type coercion to parse the entire string (parseFloat does not do that)
    // and use parseFloat to ensure strings of pure whitespace fail
    return !isNaN(str) && !isNaN(parseFloat(str));
}

/**
 * Test the current values in all launch site input fields to see if they are valid.
 * Notify the user about any issues so they can be corrected.
 * @returns {boolean} True if launch site data is okay. False otherwise.
 */
function verifyLaunchSiteData() {
    var launchSiteName = launchSiteNameElement.value.trim();
    if (0 == launchSiteName.length) {
        launchSiteNameElement.focus();
        window.alert('A name is required to save a launch site.');
        return false;
    } else if (-1 != launchSiteNames.indexOf(launchSiteName)) {
        launchSiteNameElement.focus();
        window.alert('This name is already used for another launch site.');
        return false;
    }

    if (!isNumeric(launchSiteLatitudeElement.value)) {
        launchSiteLatitudeElement.focus();
        window.alert('The launch site latitude is not a number.');
        return false;
    } else {
        let launchSiteLatitude = parseFloat(launchSiteLatitudeElement.value);
        if (launchSiteLatitude < -90 || launchSiteLatitude > 90) {
            launchSiteLatitudeElement.focus();
            window.alert('The launch site latitude is not within the valid range.');
            return false;
        }
    }

    if (!isNumeric(launchSiteLongitudeElement.value)) {
        launchSiteLongitudeElement.focus();
        window.alert('The launch site longitude is not a number.');
        return false;
    } else {
        let launchSiteLongitude = parseFloat(launchSiteLongitudeElement.value);
        if (launchSiteLongitude < -180 || launchSiteLongitude > 180) {
            launchSiteLongitudeElement.focus();
            window.alert('The launch site longitude is not within the valid range.');
            return false;
        }
    }
    return true;
}

/**
 *  Store the launch site values currently in our UI into the database.
 *  @returns {boolean} True if the launch site was successfully saved.  False otherwise.
 */
function saveLaunchSiteToDb() {
    if (null == dbLaunchSites) {
        console.debug('Tried to add a new launch site to the database before it was loaded.')
        return false;
    }

    const launchSiteName = launchSiteNameElement.value;
    if (0 == launchSiteName.length) {
        console.debug(`Unable to save launch site with invalid name.`);
        return false;
    }

    const launchSiteLocation = getLaunchSiteLocation();
    if (null == launchSiteLocation) {
        console.debug(`Unable to save launch site with invalid location coordinates.`);
        return false;
    }

    // Change to a known invalid value for easier checks upon loading.
    let waiverLatitude = parseFloat(waiverLatitudeElement.value);
    if (isNaN(waiverLatitude) || waiverLatitude < -90.0 || waiverLatitude > 90.0) {
        waiverLatitude = 360.0;
    }

    let waiverLongitude = parseFloat(waiverLongitudeElement.value);
    if (isNaN(waiverLongitude) || waiverLongitude < -180.0 || waiverLongitude > 180.0) {
        waiverLongitude = 360.0;
    }

    let wavierRadius = parseFloat(waiverRadiusElement.value.replaceAll(',', ''));
    if (wavierRadius < 0.0) {
        wavierRadius = 0.0;
    }

    // Altitude is a hidden field, so it should always have a valid value
    const waiverAltitude = parseInt(waiverAltitudeElement.value.replaceAll(',', ''));

    // Begin the save process now that we have all the launch site's data
    const objectStore = dbLaunchSites.transaction('DriftCast_Sites', 'readwrite').objectStore('DriftCast_Sites');
    const addRequest = objectStore.add({
        name: launchSiteName,
        latitude: launchSiteLocation.latitude,
        longitude: launchSiteLocation.longitude,
        elevation: -1,
        waiver_latitude: waiverLatitude,
        waiver_longitude: waiverLongitude,
        waiver_altitude: waiverAltitude,
        waiver_radius: wavierRadius
    });

    addRequest.onerror = (event) => {
        console.error(`An error occurred while saving a new launch site: ${launchSiteName}`);
        return false;
    }

    addRequest.onsuccess = (event) => {
        console.log(`A new launch site was added to the database: ${launchSiteName}`);
    }
    return true;
}

/** Remove the currently selected launch site from our database. */
async function deleteCurrentLaunchSite() {
    if (null == dbLaunchSites) {
        window.alert(`Unable to access the database. Please try again later.`);
        return;
    }

    // Check the launch site selection input for the current launch site's name
    const launchSiteName = launchSiteSelector.value;
    
    // Verify the user really meant to delete the launch site before proceeding
    if (!window.confirm(`Do you really want to delete your launch site ${launchSiteName}?`)) {
        return;
    }

    // Remove the selected launch site's details from our database
    const deleteRequest = dbLaunchSites.transaction('DriftCast_Sites', 'readwrite')
        .objectStore('DriftCast_Sites')
        .delete(launchSiteName);
    
    deleteRequest.onsuccess = () => {
        // Remove the deleted launch site's name from the selector element
        if (launchSiteSelector.options.length > 1) {
            // Remove the launch site's name from our array
            const index = launchSiteNames.indexOf(launchSiteName);
            if (index !== -1) {
                launchSiteNames.splice(index, 1);
            }

            // Remove the launch site from our selector
            launchSiteSelector.remove(launchSiteSelector.options.length - 1);

            // Switch to the first entry still available
            launchSiteSelector.selectedIndex = 0;

            // Retrieve the selected launch site's details from our database
            dbLaunchSites.transaction('DriftCast_Sites')
                .objectStore('DriftCast_Sites')
                .get(launchSiteSelector.value)
                .onsuccess = (dbEvent) => {
                    updateLaunchSiteDisplay(dbEvent.target.result);
                };
        } else {
            resetLaunchSiteDisplay();
            updateLaunchSiteUI(LaunchSiteStatus.NOSAVES);
        }
    };

    deleteRequest.onerror = (dbEvent) => {
        console.error(`Attempting to delete ${launchSiteName} from the database failed: ${dbEvent.error}`);
        window.alert(`Unable to access the database. Please try again later.`);
    };
}

/**
 * Enables or disable all launch site related UI fields.
 * @param {boolean} isDisabled - Value to set all launch site UI elements' disabled flags.
 */
function swapLaunchSiteInputDisabled(isDisabled) {
    launchSiteNameElement.disabled = isDisabled;
    launchSiteLatitudeElement.disabled = isDisabled;
    launchSiteLongitudeElement.disabled = isDisabled;
    waiverLatitudeElement.disabled = isDisabled;
    waiverLongitudeElement.disabled = isDisabled;
    waiverRadiusElement.disabled = isDisabled;
}

/**
 * Enables and/or disables specific launch site UI fields based on the new status.
 * @param {object} newStatus - Identifies which launch site UI status is being switched to.
 */
function updateLaunchSiteUI(newStatus) {
    if (LaunchSiteStatus.NOSAVES == newStatus) {
        swapLaunchSiteInputDisabled(false);

        // Disable the launch site selector since it is empty
        launchSiteSelector.disabled = true;

        // No need for any buttons other than Save to start
        launchSiteCancelButton.hidden = true;
        launchSiteSaveButton.hidden = false;
        launchSiteEditButton.hidden = true;
        launchSiteDeleteButton.hidden = true;
        launchSiteNewButton.hidden = true;
    } else if (LaunchSiteStatus.CREATING == newStatus) {
        swapLaunchSiteInputDisabled(false);

        // Do not allow selecting a different launch site while creating one
        launchSiteSelector.disabled = true;

        // Reset all the launch site inputs to initial values
        launchSiteNameElement.value = '';
        launchSiteLatitudeElement.value = '';
        launchSiteLongitudeElement.value = '';
        waiverLatitudeElement.value = '';
        waiverLongitudeElement.value = '';
        waiverRadiusElement.value = '';
        waiverAltitudeElement.value = '';

        // Allow the user to Save the new launch site or cancel out
        launchSiteCancelButton.hidden = false;
        launchSiteSaveButton.hidden = false;
        launchSiteEditButton.hidden = true;
        launchSiteDeleteButton.hidden = true;
        launchSiteNewButton.hidden = true;
    } else if (LaunchSiteStatus.EDITING == newStatus) {
        swapLaunchSiteInputDisabled(false);

        // Override the name field as locked since the user is editing the selected site
        launchSiteNameElement.disabled = true;

        // Do not allow selecting a different launch site while editing one
        launchSiteSelector.disabled = true;

        // Allow the user to Save the new launch site or cancel out
        launchSiteCancelButton.hidden = false;
        launchSiteSaveButton.hidden = false;
        launchSiteEditButton.hidden = true;
        launchSiteDeleteButton.hidden = true;
        launchSiteNewButton.hidden = true;
    } else { // Defaulting to LaunchSiteStatus.INACTIVE
        swapLaunchSiteInputDisabled(true);

        // Allow the user to select a different launch site
        launchSiteSelector.disabled = false;

        // Allow the user to Save the new launch site or cancel out
        launchSiteCancelButton.hidden = true;
        launchSiteSaveButton.hidden = true;
        launchSiteEditButton.hidden = false;
        launchSiteDeleteButton.hidden = false;
        launchSiteNewButton.hidden = false;
    }

    currentLaunchSiteStatus = newStatus;
}

/**
 * Copy values retrieved from the database into the UI fields.
 * @param {cursor} dbCursor - Cursor returned from the launch site database.
 */
function updateLaunchSiteDisplay(dbCursor) {
    launchSiteNameElement.value = dbCursor.name;
    launchSiteLatitudeElement.value = dbCursor.latitude;
    launchSiteLongitudeElement.value = dbCursor.longitude;

    // Switch to default display if waiver data has not been saved.
    if (isNaN(dbCursor.waiver_latitude)) {
        waiverLatitudeElement.value = '';
    } else if (dbCursor.waiver_latitude < -90.0 || dbCursor.waiver_latitude > 90.0) {
        waiverLatitudeElement.value = '';
    } else {
        waiverLatitudeElement.value = dbCursor.waiver_latitude;
    }

    if (isNaN(dbCursor.waiver_longitude)) {
        waiverLongitudeElement.value = '';
    } else if (dbCursor.waiver_longitude < -180.0 || dbCursor.waiver_longitude > 180.0) {
        waiverLongitudeElement.value = '';
    } else {
        waiverLongitudeElement.value = dbCursor.waiver_longitude;
    }

    if (isNaN(dbCursor.waiver_altitude || dbCursor.waiver_altitude <= 0.0)) {
        waiverAltitudeElement.value = '';
    } else {
        waiverAltitudeElement.value = dbCursor.waiver_altitude;
    }
}

/** Return all launch site related UI fields back to their default display values. */
function resetLaunchSiteDisplay() {
    clearLaunchSiteSelector();
    launchSiteNameElement.value = '';
    launchSiteLatitudeElement.value = '';
    launchSiteLongitudeElement.value = '';
    waiverLatitudeElement.value = '';
    waiverLongitudeElement.value = '';
    waiverRadiusElement.value = '';
}

/**
 * Creates a table for display of drifting calucation results if one does not exist.
 * If one does exist, it clears all previous contents before adding the latest data.
 * @param {Array.<LaunchSimulationData>} launchList - A new table row will be added for each launch.
 */
function updateStaticLandingScatterImage(launchList) {
    // Do nothing if the API key is invalid
    if (defaultMapApiKey === googleMapApiKey)
        return;

    staticMapImage.hidden = false;

    // The beginning of the URL does not change.
    let staticMapUrl = 'https://maps.googleapis.com/maps/api/staticmap';

    // Might want to change the resolution to match narrow screens in the future.
    staticMapUrl += '?size=640x640';

    if (launchList.length > 0) {
        // Assuming the launch location is identical for all simulations in the list.
        const launchPosition = launchList[0].getLaunchLocation();
        staticMapUrl += `&markers=color:red%7C${launchPosition.latitude.toFixed(6)},${launchPosition.longitude.toFixed(6)}`;
    }

    // Append a marker for each time slot.
    for (let i = 0; i < launchList.length; ++i) {
        // Remove the AM and PM designators from our time strings.
        const fullLaunchTime = launchList[i].getLaunchTime();

        // Standard markers only allow single digits, so use custom icons for 10, 11, and 12.
        if (3 == fullLaunchTime.length) {
            let hourNumber = parseInt(fullLaunchTime.slice(0, 1));
            if (null == hourNumber || isNaN(hourNumber)) {
                hourNumber = 0;
            }

            const markerColor = getHourColor(hourNumber);
            staticMapUrl += `&markers=color:${markerColor.name}%7Clabel:${fullLaunchTime.slice(0,1)}`;
        } else {
            let customIcon = '';
            const hourNumber = parseInt(fullLaunchTime.slice(0, 2));
            if (10 == hourNumber) {
                customIcon = 'https://gpsdriftcast.com/images/ten.png';
            } else if (11 == hourNumber) {
                customIcon = 'https://gpsdriftcast.com/images/eleven.png';
            } else if (12 == hourNumber) {
                customIcon = 'https://gpsdriftcast.com/images/twelve.png';
            }

            if (customIcon.length > 0) {
                staticMapUrl += `&markers=icon:${customIcon}`;
            } else {
                continue;
            }
        }

        const landingPosition = launchList[i].getLandingLocation();
        staticMapUrl += `%7C${landingPosition.latitude.toFixed(6)},${landingPosition.longitude.toFixed(6)}`;
    }

    // Final pieces are map type and Google Maps API Key
    staticMapUrl += `&maptype=hybrid&key=${googleMapApiKey}`;

    staticMapImage.src = staticMapUrl;
}

/**
 * Creates a table for display of drifting calucation results if one does not exist.
 * If one does exist, it clears all previous contents before adding the latest data.
 * @param {Array.<LaunchSimulationData>} launchList - A new table row will be added for each launch.
 */
function updateDriftResultTable(launchList) {
    if (null == driftResultTable) {
        return;
    }

    // Remove any data on display from previous drift calculations.
    const previousDriftData = driftResultTable.querySelector('tbody');
    if (null != previousDriftData) {
        driftResultTable.removeChild(previousDriftData);
    }

    // Create a new tbody to hold our latest drift result data.
    const driftResultBody = document.createElement('tbody');

    // creating all cells
    for (let i = 0; i < launchList.length; ++i) {
        // Creates a new row for our table.
        const row = document.createElement('tr');

        // Launch window start time.
        const timeCell = document.createElement('td');
        timeCell.appendChild(document.createTextNode(`${launchList[i].getLaunchTime()}`));
        row.appendChild(timeCell);

        // Wind forecast model.
        const windModelCell = document.createElement('td');
        windModelCell.appendChild(document.createTextNode(`${launchList[i].getWindModelName()}`));
        row.appendChild(windModelCell);

        // Average wind speed at ground level.
        const groundWindSpeed = Math.round(Math.abs(launchList[i].groundWindSpeed));
        const windSpeedCell = document.createElement('td');

        // Indicate level of safety by transitioning background color from green to yellow to red.
        switch (groundWindSpeed) {
            case 0:
            case 1:
            case 2:
                windSpeedCell.style.background = '#32CD32';
                break;
            case 3:
            case 4:
                windSpeedCell.style.background = '#00FF00';
                break;
            case 5:
            case 6:
                windSpeedCell.style.background = '#40ff00';
                break;
            case 7:
            case 8:
                windSpeedCell.style.background = '#80ff00';
                break;
            case 9:
            case 10:
                windSpeedCell.style.background = '#bfff00';
                break;
            case 11:
            case 12:
                windSpeedCell.style.background = '#ffff00';
                break;
            case 13:
            case 14:
                windSpeedCell.style.background = '#ffbf00';
                break;
            case 15:
            case 16:
                windSpeedCell.style.background = '#ff8000';
                break;
            case 17:
            case 18:
            case 19:
                windSpeedCell.style.background = '#ff4000';
                break;
            default:
                windSpeedCell.style.background = '#ff0000';
                break;
        }
        windSpeedCell.appendChild(document.createTextNode(`${groundWindSpeed} MPH`));
        row.appendChild(windSpeedCell);

        // Average wind direction at ground level.
        const windDirectionCell = document.createElement('td');
        windDirectionCell.appendChild(document.createTextNode(`${Math.round(launchList[i].groundWindDirection)}°`));
        row.appendChild(windDirectionCell);

        // Apogee of the rocket.
        const apogeeCell = document.createElement('td');
        apogeeCell.appendChild(document.createTextNode(`${launchList[i].getApogee()} ft`));
        row.appendChild(apogeeCell);

        // Distance the rocket weathercocked.
        const weathercockDistanceCell = document.createElement('td');
        const launchPosition = launchList[i].getLaunchLocation();
        const apogeePosition = launchList[i].getApogeeLocation();
        let weathercockDist = 0;
        if (null != launchPosition && null != apogeePosition) {
            weathercockDist = Math.round(metersToFeet(distanceBetweenLocations(launchPosition, apogeePosition)));
        }
        weathercockDistanceCell.appendChild(document.createTextNode(`${weathercockDist} ft`));
        row.appendChild(weathercockDistanceCell);

        // Distance from the launch pad to where the rocket landed.
        const driftDistanceCell = document.createElement('td');
        const landingPosition = launchList[i].getLandingLocation();
        let driftDist = 0;
        let driftBearing = NaN;
        if (null != launchPosition && null != landingPosition) {
            driftDist = Math.round(metersToFeet(distanceBetweenLocations(launchPosition, landingPosition)));
            driftBearing = bearingBetweenLocations(launchPosition, landingPosition);
        }
        driftDistanceCell.appendChild(document.createTextNode(`${driftDist} ft`));
        row.appendChild(driftDistanceCell);

        // Bearing from the launch pad to where the rocket landed.
        const driftBearingCell = document.createElement('td');
        driftBearingCell.appendChild(document.createTextNode(`${Math.round(driftBearing)}°`));
        row.appendChild(driftBearingCell);

        driftResultBody.appendChild(row);
    }

    // Place our new body full of drift result data into the table.
    driftResultTable.appendChild(driftResultBody);

    // Switch the table to visible now that it has been filled out.
    driftResultDiv.hidden = false;
}

/**
 * Fired when the whole page has loaded, including all dependent resources except
 * those that are loaded lazily.
 */
window.onload = () => {
    // Print a version into the log to help keep track between iterations.
    console.log('GPS DriftCast 1.4.1');

    let launchDate = new Date();
    let launchStartHour = launchDate.getHours();

    // Defaulting to 4pm due to personal bias
    let launchEndHour = 16;

    // Use Saturday as initial value if the current day is earlier in the week
    const launchDay = launchDate.getDay();
    if (launchDay < 6) {
        launchDate.setTime(launchDate.getTime() + ((6 - launchDay) * secondsInDay));

        // Set the start time based on typical launch hours
        launchStartHour = 9;
    } else if (launchStartHour < 16) {
        // Today is a Saturday, so just update the start and end times
        if (launchStartHour > 9) {
            --launchStartHour;
        } else {
            launchStartHour = 9;
        }
    } else if (launchStartHour < 23) {
        launchEndHour = launchStartHour + 1;
    } else {
        // It appears start and end times will span across days, so skip ahead to the following Saturday
        launchDate.setTime(launchDate.getTime() + (7 * secondsInDay));
        launchStartHour = 9;
    }

    // Add leading zeros if the numbers are single digit
    let monthString;
    if (launchDate.getMonth() < 9) {
        monthString = '0' + (launchDate.getMonth() + 1).toString();
    } else {
        monthString = (launchDate.getMonth() + 1).toString();
    }

    let dayString;
    if (launchDate.getDate() < 10) {
        dayString = '0' + launchDate.getDate().toString();
    } else {
        dayString = launchDate.getDate().toString();
    }

    // Initialize the date element and time elements
    launchDateElement.value = `${launchDate.getFullYear()}-${monthString}-${dayString}`;

    // Prevent the user from selecting a date too far into the future
    const maxDate = new Date();
    maxDate.setTime(maxDate.getTime() + (maxDaysFutureOpenMeteo * secondsInDay));

    launchDateElement.max = `${maxDate.getFullYear()}-${(maxDate.getMonth() + 1).toString().padStart(2, '0')}-${maxDate.getDate().toString().padStart(2, '0')}`;

    setStartTimeValue(launchStartHour);
    setEndTimeValue(launchEndHour);

    // Open our database of launch sites
    const dbSitesOpenRequest = window.indexedDB.open('DriftCast_Sites', 1);

    // Event handlers to act on the database being opened successfully
    dbSitesOpenRequest.onsuccess = (event) => {
        // Store the result of opening the database in the db variable. This is used a lot below
        dbLaunchSites = dbSitesOpenRequest.result;

        const loadingObjectStore = dbLaunchSites.transaction('DriftCast_Sites').objectStore('DriftCast_Sites');

        const countRequest = loadingObjectStore.count();
        countRequest.onsuccess = () => {
            console.log(`Loading ${countRequest.result} launch sites from our database.`);
            if (countRequest.result > 0) {
                let copyDataToUi = true;

                // Ensure we do not add duplicate entries
                clearLaunchSiteSelector();

                // Switch the UI elements into static displays
                updateLaunchSiteUI(LaunchSiteStatus.INACTIVE);

                loadingObjectStore.openCursor().onsuccess = (event) => {
                    const cursor = event.target.result;
                    // Check if the cursor still contains valid launch site data
                    if (cursor) {
                        const launchSiteOption = document.createElement('option');
                        launchSiteOption.value = cursor.value.name;
                        launchSiteOption.text = cursor.value.name;
                        launchSiteSelector.add(launchSiteOption);

                        // Update our cached data associated with the selector
                        launchSiteNames.push(cursor.value.name);

                        // Copy the first launch site's data into our UI elements
                        if (copyDataToUi) {
                            updateLaunchSiteDisplay(cursor.value);
                            copyDataToUi = false;
                        }
                        
                        // Continue on to the next item in the cursor
                        cursor.continue();
                    } else {
                        // There is no more data to load
                        return;
                    }
                };
            }
        }
    };

    // Handling any errors, though not really sure what a good response should be
    dbSitesOpenRequest.onerror = (event) => {
        console.error('Error loading launch site database.');
        console.error(event);
    };

    // Create our database since it does not currently exist
    dbSitesOpenRequest.onupgradeneeded = (event) => {
        dbLaunchSites = event.target.result;
        console.log('Creating our database.');

        dbLaunchSites.onerror = (event) => {
            console.error('Error loading database.');
        };

        // Create an objectStore for this database
        const objectStore = dbLaunchSites.createObjectStore('DriftCast_Sites', { keyPath: 'name' });

        // Define what data items the objectStore will contain
        objectStore.createIndex('latitude', 'latitude', { unique: false });
        objectStore.createIndex('longitude', 'longitude', { unique: false });
        objectStore.createIndex('elevation', 'elevation', { unique: false });
        objectStore.createIndex(waiverLatitudeId, waiverLatitudeId, { unique: false });
        objectStore.createIndex(waiverLongitudeId, waiverLongitudeId, { unique: false });
        objectStore.createIndex(waiverRadiusId, waiverRadiusId, { unique: false });
        objectStore.createIndex(waiverAltitudeId, waiverAltitudeId, { unique: false });
    };

    // Register to handle clicking the Save launch site button
    launchSiteSaveButton.addEventListener('click', (event) => {
        if (LaunchSiteStatus.CREATING == currentLaunchSiteStatus || LaunchSiteStatus.NOSAVES == currentLaunchSiteStatus) {
            // Verify all the required data fields contain valid values
            if (!verifyLaunchSiteData()) {
                return;
            }
            // If the saved launch site is new, add its name to the selector
            const launchSiteName = launchSiteNameElement.value;
            if (-1 == launchSiteNames.indexOf(launchSiteName)) {
                const launchSiteOption = document.createElement('option');
                launchSiteOption.value = launchSiteName;
                launchSiteOption.text = launchSiteName;
                launchSiteSelector.add(launchSiteOption);

                // Update our cached data associated with the selector
                launchSiteNames.push(launchSiteName);
                launchSiteSelector.selectedIndex = launchSiteSelector.options.length - 1;
            }

            // Perform the actual save. Another will occur later if a new elevation is obtained
            if (saveLaunchSiteToDb()) {
                // Switch the UI to a static display now that the launch site was saved
                updateLaunchSiteUI(LaunchSiteStatus.INACTIVE);
            }
        } else {
            // The user is editing an existing launch site
            let launchSiteLatitude = parseFloat(launchSiteLatitudeElement.value);
            if (isNaN(launchSiteLatitude)) {
                launchSiteLatitudeElement.focus();
                window.alert(`Launch site latitude is a required field.`);
                return;
            }
            if (Math.abs(launchSiteLatitude) > 90) {
                launchSiteLatitudeElement.focus();
                window.alert(`Launch site latitude is not an expected value: ${launchSiteLatitude}`);
                return;
            }

            let launchSiteLongitude = parseFloat(launchSiteLongitudeElement.value);
            if (isNaN(launchSiteLongitude)) {
                launchSiteLatitudeElement.focus();
                window.alert(`Launch site longitude is a required field.`);
                return;
            }
            if (Math.abs(launchSiteLongitude) > 180) {
                launchSiteLatitudeElement.focus();
                window.alert(`Launch site longitude is not an expected value: ${launchSiteLongitude}`);
                return;
            }

            // Begin the save process
            const objectStore = dbLaunchSites.transaction('DriftCast_Sites', 'readwrite').objectStore('DriftCast_Sites');
            const launchSiteName = launchSiteNameElement.value;
            const launchSiteRequest = objectStore.get(launchSiteName);
    
            launchSiteRequest.onsuccess = () => {
                // Get the remaining launch site values from our UI
                let waiverRadius = parseFloat(waiverRadiusElement.value.replaceAll(',', ''));
                if (isNaN(waiverRadius) || (waiverRadius < 0.0)) {
                    console.debug(`Changing wavier radius to zero for save due to an invalid value: ${waiverRadius}`);
                    waiverRadius = 0.0;
                }
                let waiverLatitude = parseFloat(waiverLatitudeElement.value);
                if (isNaN(waiverLatitude) || (Math.abs(waiverLatitude) > 90)) {
                    console.debug(`Replacing wavier latitude for save due to an invalid value: ${waiverLatitude}`);
                    waiverLatitude = 360.0;
                }
                let waiverLongitude = parseFloat(waiverLongitudeElement.value);
                if (isNaN(waiverLongitude) || (Math.abs(waiverLongitude) > 180)) {
                    console.debug(`Replacing wavier longitude for save due to an invalid value: ${waiverLongitude}`);
                    waiverLongitude = 360.0;
                }

                // Update the database cursor's members
                launchSiteRequest.result.latitude = launchSiteLatitude;
                launchSiteRequest.result.longitude = launchSiteLongitude;
                launchSiteRequest.result.waiver_latitude = waiverLatitude;
                launchSiteRequest.result.waiver_longitude = waiverLongitude;
                launchSiteRequest.result.waiver_radius = waiverRadius;

                // Finally we can attempt the actual database save
                const updateRequest = objectStore.put(launchSiteRequest.result);
                
                updateRequest.onsuccess = () => {
                    // Switch the UI to a static display now that the launch site was saved
                    updateLaunchSiteUI(LaunchSiteStatus.INACTIVE);
                };
    
                updateRequest.onerror = () => {
                    console.error(`An error occurred while saving ${launchSiteName} - ${updateRequest.error}`);
                }
            };

            launchSiteRequest.onerror = () => {
                console.error(`Unable to find a database entry named ${launchSiteName} - ${launchSiteRequest.error}`);
            }
        }
    });

    // Register to handle clicking the New launch site button
    launchSiteNewButton.addEventListener('click', (event) => {
        updateLaunchSiteUI(LaunchSiteStatus.CREATING);
    });

    // Register to handle clicking the Cancel launch site button
    launchSiteCancelButton.addEventListener('click', (event) => {
        if (null != dbLaunchSites) {
            // Check the launch site selection input for what to display
            const previousLaunchSiteName = launchSiteSelector.value;

            if (previousLaunchSiteName.length > 0) {
                // Retrieve the selected launch site's details from our database
                dbLaunchSites.transaction('DriftCast_Sites')
                    .objectStore('DriftCast_Sites')
                    .get(previousLaunchSiteName)
                    .onsuccess = (dbEvent) => {
                        updateLaunchSiteDisplay(dbEvent.target.result);
                    };
            }
        }
        updateLaunchSiteUI(LaunchSiteStatus.INACTIVE);
    });

    // Register to handle clicking the Edit launch site button
    launchSiteEditButton.addEventListener('click', (event) => {
        updateLaunchSiteUI(LaunchSiteStatus.EDITING);
    });

    // Register to handle clicking the Delete launch site button
    launchSiteDeleteButton.addEventListener('click', async (event) => {
        await deleteCurrentLaunchSite();
    });

    // Handle selection of a different launch site from our list
    launchSiteSelector.addEventListener('change', (changeEvent) => {
        if (null != dbLaunchSites) {
            // Retrieve the selected launch site's details from our database
            dbLaunchSites.transaction('DriftCast_Sites')
                .objectStore('DriftCast_Sites')
                .get(changeEvent.target.value)
                .onsuccess = (dbEvent) => {
                    updateLaunchSiteDisplay(dbEvent.target.result);
                };
        }
    });

    // Ensure the launch date is within the range for which wind forecasts are available
    launchDateElement.addEventListener('change', (event) => {
        // Convert into just a date ignoring hours, minutes, and seconds
        let launchDay = new Date();
        let numYear = parseInt(event.target.value.substring(0, 4));
        let numMonth = parseInt(event.target.value.substring(5, 7));
        let numDay = parseInt(event.target.value.substring(8, 10));
        launchDay = new Date(numYear, numMonth - 1, numDay);

        let today = new Date();
        today = new Date(today.getFullYear(), today.getMonth(), today.getDate());

        let deltaDays = (launchDay - today) / secondsInDay;
        console.log(`Requesting ${deltaDays} in the past.`);
        if (numYear < 2022) {
            console.debug('Weather history before 2022 is not available.');
        } else if (deltaDays > maxDaysFutureOpenMeteo) {
            console.debug('Too far in the future.');
        }
    });

    // Try to keep the end time within a valid range of the start time
    startTimeElement.addEventListener('change', (event) => {
        // Get the current start and end times
        const startHour = parseInt(event.target.value.substring(0, 2));
        var endHour = parseInt(endTimeElement.value.substring(0, 2));

        if (endHour <= startHour) {
            // The end time cannot be earlier than our start time
            setEndTimeValue(startHour + 1);
        } else if ((endHour - startHour) > 11) {
            // Maximum launch duration is capped at 12 hours
            setEndTimeValue(startHour + 11);
        }
    });

    // Show/hide the weathercock data entry fields when "Apply Weathercocking" is changed
    applyWeathercockingElement.addEventListener('click', (event) => {
        weathercockDataElement.hidden = !event.target.checked;
    });

    // Update recovery related UI fields when the users switches between single and dual deployment
    document.querySelectorAll("input[name='deploy_mode']").forEach((input) => {
        input.addEventListener(
            'click',
            (event) => {
                if (event.target.value == 'single_deploy') {
                    drogueDecentRateElement.disabled = true;
                    mainEventAltitudeElement.disabled = true;
                } else {
                    if ('' == drogueDecentRateElement.value) {
                        drogueDecentRateElement.value = 75;
                    }
                    if ('' == mainEventAltitudeElement.value) {
                        mainEventAltitudeElement.value = 500;
                    }
                    drogueDecentRateElement.disabled = false;
                    mainEventAltitudeElement.disabled = false;
                }
            }
        );
    });

    calculateDriftButton.addEventListener('click', async () => {
        // Disable the user's ability to save until our data is refreshed.
        if (null != saveLandingPlotsButton) {
            saveLandingPlotsButton.disabled = true;
            saveLandingPlotsButton.hidden = true;
        }

        if (null != saveFlightPlotsButton) {
            saveFlightPlotsButton.disabled = true;
            saveFlightPlotsButton.hidden = true;
        }

        if (null != saveGroundPathsButton) {
            saveGroundPathsButton.disabled = true;
            saveGroundPathsButton.hidden = true;
        }

        // Hide any previous drift results.
        staticMapImage.hidden = true;
        driftResultDiv.hidden = true;

        // Let the user know something is happening in the background.
        if (null != statusDisplayElement) {
            statusDisplayElement.textContent = 'Calculating drift...';
            statusDisplayElement.hidden = false;
            statusDisplayElement.scrollIntoView({ behavior: "instant", block: "end" });
        }

        // Calculate new drift and landing results
        launchSimulationList = await requestOpenMeteoWind();
        if (launchSimulationList.length > 0) {
            // No need to continue showing our text feedback now that results are ready.
            if (null != statusDisplayElement) {
                statusDisplayElement.hidden = true;
            }

            // Allow the user to save now that valid drift and landing data is available.
            if (null != saveLandingPlotsButton) {
                saveLandingPlotsButton.disabled = false;
                saveLandingPlotsButton.hidden = false;
            }
            if (null != saveFlightPlotsButton) {
                saveFlightPlotsButton.disabled = false;
                saveFlightPlotsButton.hidden = false;
            }
            if (null != saveGroundPathsButton) {
                saveGroundPathsButton.disabled = false;
                saveGroundPathsButton.hidden = false;
            }
            updateStaticLandingScatterImage(launchSimulationList);
            updateDriftResultTable(launchSimulationList);

            // Try to bring everything into view now the elements are visible.
            driftResultTable.scrollIntoView({ behavior: "instant", block: "start" });
        } else {
            // Let the user know something bad happened.
            if (null != statusDisplayElement) {
                statusDisplayElement.textContent = 'An error occurred.'
            }
        }
    });

    // The user wants to save a KML file containing landing plots
    saveLandingPlotsButton.addEventListener('click', async (event) => {
        if (null != launchSimulationList && launchSimulationList.length > 0) {
            const launchSiteLocation = getLaunchSiteLocation();
            let waiverLatitude = parseFloat(waiverLatitudeElement.value);
            if (isNaN(waiverLatitude)) {
                waiverLatitude = launchSiteLocation.latitude;
            } else if ((waiverLatitude > 90.0) || (waiverLatitude < -90.0)) {
                waiverLatitude = launchSiteLocation.latitude;
            }
        
            let waiverLongitude = parseFloat(waiverLongitudeElement.value);
            if (isNaN(waiverLongitude)) {
                waiverLongitude = launchSiteLocation.longitude;
            } else if ((waiverLongitude > 180.0) || (waiverLongitude < -180.0)) {
                waiverLongitude = launchSiteLocation.longitude;
            }
            const waiverLocation = new GeoLocation(waiverLatitude, waiverLongitude);

            let waiverRadius = parseFloat(waiverRadiusElement.value.replaceAll(',', ''));
            if (isNaN(waiverRadius)) {
                waiverRadius = 0;
            }

            await saveLandingScatter(launchSiteLocation, waiverLocation, waiverRadius, launchSimulationList);
        } else {
            console.debug(`Skipping writing a landing plot KML file since no simulation data was returned.`);
        }
    });

    // The user wants to save a KML file containing flight paths
    saveFlightPlotsButton.addEventListener('click', async (event) => {
        if (null != launchSimulationList && launchSimulationList.length > 0) {
            const launchSiteLocation = getLaunchSiteLocation();
            let waiverLatitude = parseFloat(waiverLatitudeElement.value);
            if (isNaN(waiverLatitude)) {
                waiverLatitude = launchSiteLocation.latitude;
            } else if ((waiverLatitude > 90.0) || (waiverLatitude < -90.0)) {
                waiverLatitude = launchSiteLocation.latitude;
            }
        
            let waiverLongitude = parseFloat(waiverLongitudeElement.value);
            if (isNaN(waiverLongitude)) {
                waiverLongitude = launchSiteLocation.longitude;
            } else if ((waiverLongitude > 180.0) || (waiverLongitude < -180.0)) {
                waiverLongitude = launchSiteLocation.longitude;
            }
            const waiverLocation = new GeoLocation(waiverLatitude, waiverLongitude);

            let waiverRadius = parseFloat(waiverRadiusElement.value.replaceAll(',', ''));
            if (isNaN(waiverRadius)) {
                waiverRadius = 0;
            }

            await saveFlightScatter(launchSiteLocation, waiverLocation, waiverRadius, launchSimulationList);
        } else {
            console.debug(`Skipping writing a flight path KML file since no simulation data was returned.`);
        }
    });

    // The user wants to save a KML file containing flight paths projected as ground tracks.
    saveGroundPathsButton.addEventListener('click', async (event) => {
        if (null != launchSimulationList && launchSimulationList.length > 0) {
            const launchSiteLocation = getLaunchSiteLocation();
            let waiverLatitude = parseFloat(waiverLatitudeElement.value);
            if (isNaN(waiverLatitude)) {
                waiverLatitude = launchSiteLocation.latitude;
            } else if ((waiverLatitude > 90.0) || (waiverLatitude < -90.0)) {
                waiverLatitude = launchSiteLocation.latitude;
            }
        
            let waiverLongitude = parseFloat(waiverLongitudeElement.value);
            if (isNaN(waiverLongitude)) {
                waiverLongitude = launchSiteLocation.longitude;
            } else if ((waiverLongitude > 180.0) || (waiverLongitude < -180.0)) {
                waiverLongitude = launchSiteLocation.longitude;
            }
            const waiverLocation = new GeoLocation(waiverLatitude, waiverLongitude);

            let waiverRadius = parseFloat(waiverRadiusElement.value.replaceAll(',', ''));
            if (isNaN(waiverRadius)) {
                waiverRadius = 0;
            }

            await saveGroundPaths(launchSiteLocation, waiverLocation, waiverRadius, launchSimulationList);
        } else {
            console.debug(`Skipping writing a ground paths KML file since no simulation data was returned.`);
        }
    });
}

/**
 * Pull all the user supplied data from our UI ignoring any bad data.
 * @param {number} windSpeed - Speed (in MPH) of the wind at ground level.
 * @param {string} speedId - Written version of the speed used for looking up the relevant UI.
 * @returns {WeathercockWindData} A new object containing weathercock data if successful, or null if not.
 */
function getWeathercockInputValues(windSpeed, speedId) {
    const distanceInput = document.getElementById(`weathercock_distance_${speedId}`);
    if (null == distanceInput) {
        console.debug(`Weathercock distance not found for wind speed ${speedId}`);
        return null;
    }

    const apogeeInput = document.getElementById(`weathercock_apogee_${speedId}`);
    if (null == apogeeInput) {
        console.debug(`Weathercock apogee not found for wind speed ${speedId}`);
        return null;
    }
            
    const distanceValue = parseInt(distanceInput.value.replaceAll(',', ''));
    if (isNaN(distanceValue)) {
        console.debug(`Weathercock distance is not a valid integer: ${distanceValue}`);
        return null;
    }

    const apogeeValue = parseInt(apogeeInput.value.replaceAll(',', ''));
    if (isNaN(distanceValue)) {
        console.debug(`Weathercock apogee is not a valid integer: ${apogeeValue}`);
        return null;
    }

    return new WeathercockWindData(windSpeed, distanceValue, apogeeValue);
}

/**
 * Reads user supplied weathercock data from our UI elements and places everything into
 * an array of objects. Return value indicates if there is valid data to use.
 * @param {Array.<WeathercockWindData>} resultsData - Array of objects containing weathercock data.
 * @returns {boolean} True if the user has supplied valid weathercock data.
 */
function loadWeathercockData(resultsData) {
    let applyWeathercockAdjustment = applyWeathercockingElement.checked;
    if (applyWeathercockAdjustment) {
        // Zero wind uses the rocket's normal apogee with no drifting
        const rocketApogee = parseInt(apogeeAltitudeElement.value.replaceAll(',', ''));
        if (isNaN(rocketApogee)) {
            window.alert(`The rocket's apogee is not valid: ${rocketApogee}.`);
            apogeeAltitudeElement.focus();
            return;
        }
        if (rocketApogee <= 0) {
            window.alert(`The rocket's apogee cannot be a negative value: ${rocketApogee}.`);
            apogeeAltitudeElement.focus();
            return;
        }
        resultsData.push(new WeathercockWindData(0, 0, rocketApogee));
        
        let windSpeedData = getWeathercockInputValues(5, 'five');
        if (null != windSpeedData) {
            resultsData.push(windSpeedData);
        }
        
        windSpeedData = getWeathercockInputValues(10, 'ten');
        if (null != windSpeedData) {
            resultsData.push(windSpeedData);
        }
        
        windSpeedData = getWeathercockInputValues(15, 'fifteen');
        if (null != windSpeedData) {
            resultsData.push(windSpeedData);
        }
        
        windSpeedData = getWeathercockInputValues(20, 'twenty');
        if (null != windSpeedData) {
            resultsData.push(windSpeedData);
        }

        if (0 == resultsData.length) {
            console.debug('Disabling weathercocking since no data could be loaded.');
            applyWeathercockAdjustment = false;
        }
    }
    return applyWeathercockAdjustment;
}

/**
 * Calculates a value within a range based on a ratio from the provided source data.
 * @param   {number} sourceValue - The position of this value within the source range is mapped to the target range.
 * @param   {number} sourceLower - Lower limit of the source range.
 * @param   {number} sourceUpper - Upper limit of the source range.
 * @param   {number} targetLower - Lower limit of the target range.
 * @param   {number} targetUpper - Upper limit of the target range.
 * @returns {number} Value from the target range equivalent to the source data's position.
 */
function linearInterpolate(sourceValue, sourceLower, sourceUpper, targetLower, targetUpper) {
    if (0 == (sourceUpper - sourceLower)) {
        console.debug(`Invalid linear range ${sourceLower} to ${sourceUpper}. Defaulting to targetLower.`);
        return targetLower;
    }

    return targetLower + ((sourceValue - sourceLower) * (((targetUpper - targetLower) / (sourceUpper - sourceLower))));
}

/**
 * Returns the provided angle in radians after conversion from degrees
 * @param   {GeoLocation} apogeeLocation - Initial launch location and to be moved upwind.
 * @param   {number} windDirection - Bearing (degrees from North) the wind is blowing.
 * @param   {number} windSpeed - Speed (MPH) the wind is blowing.
 * @param   {Array.<WeathercockWindData>} weathercockData - Array of weathercock results.
 * @returns {number} Expected lower apogee due to weathercocking or -1 if an error occurs.
 */
function weathercockAdjustment(apogeeLocation, windDirection, windSpeed, weathercockData) {
    if (0 == weathercockData.length) {
        console.debug('Unable to adjust for weathercocking without valid data.');
        return -1;
    }

    // Check if the provided wind speed is outside the provided wind data.
    if (windSpeed <= weathercockData[0].windSpeed) {
        // This will likely never be true, but always nice to double check when possible.
        if (weathercockData[0].upwindDistance > 0.0) {
            moveAlongBearing(apogeeLocation, feetToMeters(weathercockData[0].upwindDistance), windDirection);
        }
        return weathercockData[0].apogee;
    } else if (windSpeed > weathercockData[weathercockData.length - 1].windSpeed) {
        moveAlongBearing(apogeeLocation, feetToMeters(weathercockData[weathercockData.length - 1].upwindDistance), windDirection);
        return weathercockData[0].apogee;
    }

    let apogeeAltitude = -1;

    // Expecting weathercock result data for wind speeds from 0 to 20MPH in 5MPH segments.
    // Find the first entry with a speed equal or greater than the expected ground wind,
    // and perform a linear interpolation from the previous entry.
    for (let index = 1; index < weathercockData.length; ++index) {
        if (windSpeed <= weathercockData[index].windSpeed) {            
            // Wind bearing indicates where the wind is blowing from. Since we want to
            // drift upwind anyway, just use the raw value provided.

            // Determine the distance by interpolating from user provided data
            let finalDistance = linearInterpolate(windSpeed,
                                                    weathercockData[index].windSpeed,
                                                    weathercockData[index - 1].windSpeed,
                                                    weathercockData[index].upwindDistance,
                                                    weathercockData[index - 1].upwindDistance);
            moveAlongBearing(apogeeLocation, feetToMeters(finalDistance), windDirection);

            // Determine the lower apogee by interpolating from user provided data
            apogeeAltitude = linearInterpolate(windSpeed,
                                                weathercockData[index].windSpeed,
                                                weathercockData[index - 1].windSpeed,
                                                weathercockData[index].apogee,
                                                weathercockData[index - 1].apogee);
            break;
        }
    }
    return apogeeAltitude;
}

async function requestOpenMeteoWind() {
    // Start with an empty array to be filled with simulation data objects later.
    const simulationList = [];

    const launchTimes = new LaunchTimeData( launchDateElement.value,
                                            startTimeElement.value,
                                            endTimeElement.value);

    // Verify the launch hour offsets are within our expectations
    if ((launchTimes.endHour < launchTimes.startHour) && (launchTimes.endHour > 0)) {
        window.alert('The launch cannot end before it starts.');
        return simulationList;
    }
    if (launchTimes.launchDate.getFullYear() < 2022) {
        window.alert('Weather records are not available before 2022.');
        return simulationList;
    }
    if (launchTimes.endHourOffset > (24 * maxDaysFutureOpenMeteo)) {
        window.alert(`Cannot forecast more than ${maxDaysFutureOpenMeteo} days into the future.`);
        return simulationList;
    }

    // Default to using the launch site's location for our apogee position
    const launchLocation = getLaunchSiteLocation();
    if (null == launchLocation) {
        window.alert('Unable to get wind forecast without valid launch site coordinates.');
        return simulationList;
    }

    const windForecastList = await getOpenMeteoWindPredictionData(launchLocation, launchTimes);
    if (null == windForecastList) {
        console.debug('Open-Meteo wind forecast list is null.');
        return simulationList;
    }
    
    // Instantiate a new object to store the current launch event's details.
    launchLocationDetails = new LaunchLocationData(launchLocation, windForecastList[0].groundElevation, launchSiteNameElement.value);

    // Obtain the current launch event's waiver details if available.
    const waiverRadius = parseFloat(waiverRadiusElement.value.replaceAll(',', ''));
    if (!isNaN(waiverRadius)) {
        const waiverLatitude = parseFloat(waiverLatitudeElement.value);
        const waiverLongitude = parseFloat(waiverLongitudeElement.value);
        if (!isNaN(waiverLatitude) && !isNaN(waiverLongitude)) {
            launchLocationDetails.setWaiver(new GeoLocation(waiverLatitude, waiverLongitude), waiverRadius);
        }
    }

    // Verify expected rocket altitudes are valid numbers
    const apogeeAltitude = parseInt(apogeeAltitudeElement.value.replaceAll(',', ''));
    if (isNaN(apogeeAltitude)) {
        window.alert(`Apogee is not a valid number: ${apogeeAltitude}.`);
        return simulationList;
    }
    if (apogeeAltitude <= 0) {
        window.alert(`Apogee is not a valid height above ground: ${apogeeAltitude}.`);
    }

    let weathercockData = [];
    const applyWeathercockAdjustment = loadWeathercockData(weathercockData);

    // Get the rocket's decent rate under the main parachute
    const mainDescentRate = parseFloat(mainDescentRateElement.value);
    if (isNaN(mainDescentRate) || mainDescentRate <= 0.0) {
        console.debug(`Unable to calculate drift distance with an invalid main decent rate: ${mainDescentRate}`);
        return simulationList;
    }

    // Load the rocket's recovery data
    let usingDualDeployoment = dualDeployElement.checked;
    let mainDeployAltitude = -1;
    let drogueDecentRate = mainDescentRate;

    if (usingDualDeployoment) {
        // Ensure the values are positive
        mainDeployAltitude = Math.abs(parseInt(mainEventAltitudeElement.value.replaceAll(',', '')));
        drogueDecentRate = Math.abs(parseInt(drogueDecentRateElement.value));

        if (isNaN(mainDeployAltitude)) {
            window.alert(`Secondary deployment altitude is invalid: ${mainDeployAltitude}`);
            usingDualDeployoment = false;
        } else if (isNaN(drogueDecentRate)) {
            window.alert(`Defaulting to single deployment due to an invalid drogue decent rate: ${drogueDecentRate}`);
            usingDualDeployoment = false;
        }

        if (mainDeployAltitude > apogeeAltitude) {
            window.alert(`Defaulting to single deployment since second deployment ${mainDeployAltitude} is higher than apogee ${apogeeAltitude}`);
            usingDualDeployoment = false;
        } else if (0 == mainDeployAltitude) {
            window.alert(`Defaulting to single deployment since second deployment is set at ground level.`);
            usingDualDeployoment = false;
        } else if (0 == drogueDecentRate) {
            window.alert(`Defaulting to single deployment since drogue decent rate is 0.`);
            usingDualDeployoment = false;
        }

        if (!usingDualDeployoment) {
            // Reset to default values ensuring only single deployment is utilized
            mainDeployAltitude = -1;
            drogueDecentRate = mainDescentRate;
        }
    }

    // Identify what type of rocket will be launched.
    if (applyWeathercockAdjustment) {
        rocketDetails = new RocketWeathercocking(apogeeAltitude, weathercockData);
    } else {
        rocketDetails = new RocketApogee(apogeeAltitude);
    }

    // Update the rocket's recovery system.
    if (usingDualDeployoment) {
        rocketDetails.setDualDeployment(drogueDecentRate, mainDeployAltitude, mainDescentRate);
    } else {
        rocketDetails.setSingleDeployment(mainDescentRate);
    }

    let forecastHour = new Date(launchTimes.launchDate);

    windForecastList.forEach((windForecast) => {
        if (null == windForecast || 0 == windForecast.length) {
            console.debug('Failed to obtain a wind forecast.');
            simulationList.push(null);
        } else {
            const launchSimulation = driftSimulation(launchLocationDetails,
                forecastHour,
                rocketDetails,
                windForecast
            );

            // Add this completed simulation to the list
            simulationList.push(launchSimulation);

            // Move the launch time forward one hour
            forecastHour.setTime(forecastHour.getTime() + 3600000);
        }
    });

    return simulationList;
}
