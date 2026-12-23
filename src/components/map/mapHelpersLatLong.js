/* eslint-disable no-loop-func */
import _map from "lodash/map";
import _minBy from "lodash/minBy";
import { interpolateNumber } from "d3-interpolate";
import { getAverageColorFromNodes } from "../../util/colorHelpers";
import { bezier } from "./transmissionBezier";
import { NODE_NOT_VISIBLE } from "../../util/globals";
import { getTraitFromNode } from "../../util/treeMiscHelpers";
import { isColorByGenotype } from "../../util/getGenotype";
import { errorNotification } from "../../actions/notifications";

/* global L */
// L is global in scope and placed by leaflet()

// longs of original map are -180 to 180
// longs of fully triplicated map are -540 to 540
// restrict to longs between -360 to 360
const westBound = -360;
const eastBound = 360;

// interchange. this is a leaflet method that will tell d3 where to draw.
const leafletLatLongToLayerPoint = (lat, long, map) => {
  return map.latLngToLayerPoint(new L.LatLng(lat, long));
};

/* if transmission pair is legal, return a leaflet LatLng origin / dest pair
otherwise return null */
const maybeGetTransmissionPair = (latOrig, longOrig, latDest, longDest, map) => {

  // if either origin or destination are inside bounds, include
  // transmission must be less than 180 lat difference
  let pair = null;
  if (
    (longOrig > westBound || longDest > westBound) &&
    (longOrig < eastBound || longDest < eastBound) &&
    (Math.abs(longOrig - longDest) < 180)
  ) {
    pair = [
      leafletLatLongToLayerPoint(latOrig, longOrig, map),
      leafletLatLongToLayerPoint(latDest, longDest, map)
    ];
  }

  return pair;

};

/**
 * Traverses the tips of the tree to create a dict of
 * location(deme) -> list of visible tips at that location.
 * 
 * Also returns the maximum observed (tip) count across all demes
 */
const getVisibleNodesPerLocation = (nodes, visibility, geoResolution) => {
  const locationToVisibleNodes = {};
  nodes.forEach((n, i) => {
    if (n.children) return; /* only consider terminal nodes */
    const location = getTraitFromNode(n, geoResolution);
    if (!location) return; /* ignore undefined locations */
    if (!locationToVisibleNodes[location]) locationToVisibleNodes[location]=[];
    if (visibility[i] !== NODE_NOT_VISIBLE) {
      locationToVisibleNodes[location].push(n);
    }
  });

  const maxDemeCount = Object.values(locationToVisibleNodes).reduce((maxSoFar, nodes) => nodes.length > maxSoFar ? nodes.length : maxSoFar, 0);

  return [locationToVisibleNodes, maxDemeCount];
};

const buildLegendValueToArcIdx = (legendValues) => {
  const map = new Map();
  for (let i = 0; i < legendValues.length; i++) {
    map.set(legendValues[i], i);
  }
  return map;
};

/**
 * Either create arcs for the current `visibleNodes`, in the order of the legendValues, or update the arcs
 * (by updating we mean changing the arc start/end angles)
 * @param {array} visibleNodes visible nodes for this pie chart
 * @param {array} legendValues for this colorBy
 * @param {string} colorBy current color by
 * @param {array} nodeColors Array of colors for all nodes (not in correspondence with `visibleNodes`)
 * @param {array} currentArcs only used if updating. Array of current arcs.
 * @param {Map} [legendValueToArcIdx] precomputed lookup map from legend value to arc index
 * @returns {array} arcs for display
 */
const createOrUpdateArcs = (visibleNodes, legendValues, colorBy, nodeColors, currentArcs=undefined, legendValueToArcIdx=undefined) => {
  const colorByIsGenotype = isColorByGenotype(colorBy);
  const idxMap = legendValueToArcIdx || buildLegendValueToArcIdx(legendValues);
  const undefinedArcIdx = legendValues.length; /* the arc which is grey to represent undefined values on tips */
  let arcs;
  if (currentArcs) {
    /* updating arcs -- reset `_count` */
    arcs = currentArcs;
    for (let i = 0; i <= undefinedArcIdx; i++) {
      arcs[i]._count = 0;
    }
  } else {
    /* creating arcs */
    arcs = new Array(undefinedArcIdx + 1);
    for (let i = 0; i < undefinedArcIdx; i++) {
      arcs[i] = {innerRadius: 0, _count: 0, name: legendValues[i]};
    }
    arcs[undefinedArcIdx] = {innerRadius: 0, _count: 0, name: "unknown"}; // for the undefined arc
  }
  /* traverse visible nodes (for this location) to get numbers for each arc (i.e. each slice in the pie) */
  for (let i = 0; i < visibleNodes.length; i++) {
    const n = visibleNodes[i];
    const colorByValue = colorByIsGenotype ? n.currentGt : getTraitFromNode(n, colorBy);
    let arcIdx = idxMap.get(colorByValue);
    if (arcIdx === undefined) arcIdx = undefinedArcIdx;
    arcs[arcIdx]._count++;
    if (!arcs[arcIdx].color) arcs[arcIdx].color = nodeColors[n.arrayIdx];
  }
  /* turn counts into arc angles (radians) */
  let startAngle = 0;
  const angleScale = visibleNodes.length > 0 ? (2 * Math.PI) / visibleNodes.length : 0;
  for (let i = 0; i < arcs.length; i++) {
    const a = arcs[i];
    a.startAngle = startAngle;
    startAngle += angleScale * a._count;
    a.endAngle = startAngle;
    if (a.startAngle === a.endAngle) {
      // this prevents drawing a 'line' for 'empty' slices
      a.color = "";
    }
  }
  return arcs;
};


const setupDemeData = (nodes, visibility, geoResolution, nodeColors, triplicate, metadata, map, pieChart, legendValues, colorBy) => {

  const demeData = []; /* deme array */
  const demeIndices = {}; /* map of name to indices in array */

  const [locationToVisibleNodes, maxDemeCount] = getVisibleNodesPerLocation(nodes, visibility, geoResolution);
  const offsets = triplicate ? [-360, 0, 360] : [0];
  const demeToLatLongs = metadata.geoResolutions.find((x) => x.key === geoResolution).demes;
  const legendValueToArcIdx = pieChart ? buildLegendValueToArcIdx(legendValues) : null;

  let index = 0;
  offsets.forEach((OFFSET) => {
    /* count DEMES */
    for (const [location, visibleNodes] of Object.entries(locationToVisibleNodes)) {
      let lat = 0;
      let long = 0;
      let goodDeme = true;

      if (demeToLatLongs[location]) {
        lat = demeToLatLongs[location].latitude;
        long = demeToLatLongs[location].longitude + OFFSET;
      } else {
        goodDeme = false;
        console.warn("Warning: Lat/long missing from metadata for", location);
      }

      /* get pixel coordinates. `coords`: <Point> with properties `x` & `y` */
      const coords = leafletLatLongToLayerPoint(lat, long, map);

      /* add entries to
       * (1) `demeIndices` -- a dict of "deme value" to the indices of `demeData` & `arcData` where they appear
       * (2) `demeData` -- an array of objects, each with {name, count etc.}
       *      if pie charts, then `demeData.arcs` exists, if colour-blended circles, `demeData.color` exists
       */
      if (long > westBound && long < eastBound && goodDeme === true) {

        /* base deme information used for pie charts & color-blended circles */
        const deme = {
          name: location,
          count: visibleNodes.length,
          latitude: lat, // raw latitude value
          longitude: long, // raw longitude value
          coords: coords // coords are x,y plotted via d3
        };

        if (pieChart) {
          /* create the arcs for the pie chart. NB `demeDataIdx` is the index of the deme in `demeData` where this will be inserted */
          deme.arcs = createOrUpdateArcs(visibleNodes, legendValues, colorBy, nodeColors, undefined, legendValueToArcIdx);
          /* create back links between the arcs & which index of `demeData` they (will be) stored at */
          const demeDataIdx = demeData.length;
          deme.arcs.forEach((a) => {a.demeDataIdx = demeDataIdx;});
        } else {
          /* average out the constituent colours for a blended-colour circle */
          deme.color = getAverageColorFromNodes(visibleNodes, nodeColors);
        }

        demeData.push(deme);
        if (!demeIndices[location]) {
          demeIndices[location] = [index];
        } else {
          demeIndices[location].push(index);
        }
        index += 1;
      }

    }
  });

  return {
    demeData: demeData,
    demeIndices: demeIndices,
    maxDemeCount
  };
};

const constructBcurve = (
  originLatLongPair,
  destinationLatLongPair,
  extend
) => {
  return bezier(originLatLongPair, destinationLatLongPair, extend);
};

const maybeConstructTransmissionEvent = (
  node,
  child,
  demeToLatLongs,
  nodeLocation,
  childLocation,
  nodeColors,
  visibility,
  map,
  offsetOrig,
  offsetDest,
  demesMissingLatLongs,
  extend
) => {
  let latOrig, longOrig, latDest, longDest;
  let transmission;

  const origLL = demeToLatLongs[nodeLocation];
  if (origLL) {
    latOrig = origLL.latitude;
    longOrig = origLL.longitude;
  } else {
    demesMissingLatLongs.add(nodeLocation);
  }
  const destLL = demeToLatLongs[childLocation];
  if (destLL) {
    latDest = destLL.latitude;
    longDest = destLL.longitude;
  } else {
    demesMissingLatLongs.add(childLocation);
  }

  const validLatLongPair = maybeGetTransmissionPair(
    latOrig,
    longOrig + offsetOrig,
    latDest,
    longDest + offsetDest,
    map
  );

  if (validLatLongPair) {

    const Bcurve = constructBcurve(validLatLongPair[0], validLatLongPair[1], extend);

    /* set up interpolator with origin and destination numdates */
    const originNumDate = getTraitFromNode(node, "num_date");
    const destinationNumDate = getTraitFromNode(child, "num_date");
    const interpolator = interpolateNumber(originNumDate, destinationNumDate);

    /* make a Bdates array as long as Bcurve */
    const Bdates = new Array(Bcurve.length);
    const denom = Bcurve.length - 1;
    for (let i = 0; i < Bcurve.length; i++) {
      Bdates[i] = interpolator(i / denom);
    }

    /* build up transmissions object */
    transmission = {
      id: node.arrayIdx.toString() + "-" + child.arrayIdx.toString(),
      originNode: node,
      destinationNode: child,
      bezierCurve: Bcurve,
      bezierDates: Bdates,
      originName: nodeLocation,
      destinationName: childLocation,
      originCoords: validLatLongPair[0], // after interchange
      destinationCoords: validLatLongPair[1], // after interchange
      originLatitude: latOrig, // raw latitude value
      destinationLatitude: latDest, // raw latitude value
      originLongitude: longOrig + offsetOrig, // raw longitude value
      destinationLongitude: longDest + offsetDest, // raw longitude value
      originNumDate,
      destinationNumDate,
      color: nodeColors[node.arrayIdx],
      visible: visibility[child.arrayIdx] !== NODE_NOT_VISIBLE ? "visible" : "hidden", // transmission visible if child is visible
      extend: extend
    };
  }
  return transmission;
};

const maybeGetClosestTransmissionEvent = (
  node,
  child,
  demeToLatLongs,
  nodeLocation,
  childLocation,
  nodeColors,
  visibility,
  map,
  offsetOrig,
  demesMissingLatLongs,
  extend
) => {
  const possibleEvents = [];
  // iterate over offsets applied to transmission destination
  // even if map is not tripled - ie., don't let a line go across the whole world
  [-360, 0, 360].forEach((offsetDest) => {
    const t = maybeConstructTransmissionEvent(
      node,
      child,
      demeToLatLongs,
      nodeLocation,
      childLocation,
      nodeColors,
      visibility,
      map,
      offsetOrig,
      offsetDest,
      demesMissingLatLongs,
      extend
    );
    if (t) { possibleEvents.push(t); }
  });

  if (possibleEvents.length > 0) {

    const closestEvent = _minBy(possibleEvents, (event) => {
      return Math.abs(event.destinationCoords.x - event.originCoords.x);
    });
    return closestEvent;

  }

  return null;

};

const setupTransmissionData = (
  nodes,
  visibility,
  geoResolution,
  nodeColors,
  triplicate,
  metadata,
  map
) => {

  const offsets = triplicate ? [-360, 0, 360] : [0];
  const transmissionData = []; /* edges, animation paths */
  const transmissionIndices = {}; /* map of transmission id to array of indices */
  const demesMissingLatLongs = new Set();
  const demeToDemeCounts = new Map();
  const demeToLatLongs = metadata.geoResolutions.find((x) => x.key === geoResolution).demes;
  nodes.forEach((n) => {
    const nodeDeme = getTraitFromNode(n, geoResolution);
    if (n.children) {
      n.children.forEach((child) => {
        const childDeme = getTraitFromNode(child, geoResolution);
        if (nodeDeme && childDeme && nodeDeme !== childDeme) {
          // record transmission event
          const pairKey = `${nodeDeme}\0${childDeme}`;
          const extend = (demeToDemeCounts.get(pairKey) || 0) + 1;
          demeToDemeCounts.set(pairKey, extend);
          // offset is applied to transmission origin
          offsets.forEach((offsetOrig) => {
            const t = maybeGetClosestTransmissionEvent(
              n,
              child,
              demeToLatLongs,
              nodeDeme,
              childDeme,
              nodeColors,
              visibility,
              map,
              offsetOrig,
              demesMissingLatLongs,
              extend
            );
            if (t) { transmissionData.push(t); }
          });
        }
      });
    }
  });

  transmissionData.forEach((transmission, index) => {
    if (!transmissionIndices[transmission.id]) {
      transmissionIndices[transmission.id] = [index];
    } else {
      transmissionIndices[transmission.id].push(index);
    }
  });
  return {
    transmissionData: transmissionData,
    transmissionIndices: transmissionIndices,
    demesMissingLatLongs
  };
};

export const createDemeAndTransmissionData = (
  nodes,
  visibility,
  geoResolution,
  nodeColors,
  triplicate,
  metadata,
  map,
  pieChart,
  legendValues,
  colorBy,
  showTransmissionLines,
  dispatch
) => {
  /*
    walk through nodes and collect all data
    for demeData we have:
      name, coords, count, color
    for transmissionData we have:
      originNode, destinationNode, originCoords, destinationCoords, originName, destinationName
      originNumDate, destinationNumDate, color, visible
  */
  const {
    demeData,
    demeIndices,
    maxDemeCount
  } = setupDemeData(nodes, visibility, geoResolution, nodeColors, triplicate, metadata, map, pieChart, legendValues, colorBy);

  let transmissionData = [];
  let transmissionIndices = {};
  let demesMissingLatLongs = new Set(); // TODO: this won't be filled in if we're not showing transmission lines...
  if (showTransmissionLines) {
    /* second time so that we can get Bezier */
    ({ transmissionData, transmissionIndices, demesMissingLatLongs } = setupTransmissionData(
      nodes,
      visibility,
      geoResolution,
      nodeColors,
      triplicate,
      metadata,
      map
    ));
  }

  const filteredDemesMissingLatLongs = [...demesMissingLatLongs].filter((value) => {
    return value.toLowerCase() !== "unknown";
  });

  if (filteredDemesMissingLatLongs.size) {
    dispatch(errorNotification({
      message: "The following demes are missing lat/long information",
      details: [...filteredDemesMissingLatLongs].join(", ")
    }));
  }

  return {
    demeData: demeData,
    transmissionData: transmissionData,
    maxDemeCount,
    demeIndices: demeIndices,
    transmissionIndices: transmissionIndices,
    demesMissingLatLongs
  };
};

/* ******************************
********************************
UPDATE DEMES & TRANSMISSIONS
********************************
******************************* */

const updateDemeDataColAndVis = (demeData, demeIndices, nodes, visibility, geoResolution, nodeColors, pieChart, colorBy, legendValues) => {
  const demeDataCopy = demeData.slice();

  const [locationToVisibleNodes, maxDemeCount] = getVisibleNodesPerLocation(nodes, visibility, geoResolution);
  const legendValueToArcIdx = pieChart ? buildLegendValueToArcIdx(legendValues) : null;

  // update demeData, for each deme, update all elements via demeIndices lookup
  for (const [location, visibleNodes] of Object.entries(locationToVisibleNodes)) {
    if (demeIndices[location]) {
      demeIndices[location].forEach((index) => {
        /* both pie charts & circles need new counts (which modify the radius) */
        demeDataCopy[index].count = visibleNodes.length;
        if (pieChart) {
          /* update the arcs */
          demeDataCopy[index].arcs = createOrUpdateArcs(visibleNodes, legendValues, colorBy, nodeColors, demeDataCopy[index].arcs, legendValueToArcIdx);
        } else {
          /* circle demes just require a colour update */
          demeDataCopy[index].color = getAverageColorFromNodes(visibleNodes, nodeColors);
        }
      });
    }
  }

  return [demeDataCopy, maxDemeCount];
};

const updateTransmissionDataColAndVis = (transmissionData, transmissionIndices, nodes, visibility, geoResolution, nodeColors) => {
  const transmissionDataCopy = transmissionData.slice(); /* basically, instead of _.map() since we're not mapping over the data we're mutating */
  nodes.forEach((node) => {
    if (!node.children) return;

    node.children.forEach((child) => {
      const nodeLocation = getTraitFromNode(node, geoResolution);
      const childLocation = getTraitFromNode(child, geoResolution);

      if (!(nodeLocation && childLocation && nodeLocation !== childLocation)) return;

      // this is a transmission event from n to child
      const id = node.arrayIdx.toString() + "-" + child.arrayIdx.toString();
      const col = nodeColors[node.arrayIdx];
      const vis = visibility[child.arrayIdx] !== NODE_NOT_VISIBLE ? "visible" : "hidden"; // transmission visible if child is visible
      // update transmissionData via index lookup
      try {
        transmissionIndices[id].forEach((index) => {
          transmissionDataCopy[index].color = col;
          transmissionDataCopy[index].visible = vis;
        });
      } catch (_err) {
        console.warn(`Error trying to access ${id} in transmissionIndices. Map transmissions may be wrong.`);
      }
    });
  });
  return transmissionDataCopy;
};

/**
 * walk through nodes and update attributes that can mutate
 * for demeData we have: count, color
 * for transmissionData we have: color, visible
 */
export const updateDemeAndTransmissionDataColAndVis = (demeData, transmissionData, demeIndices, transmissionIndices, previousMaxDemeCount, nodes, visibility, geoResolution, nodeColors, pieChart, colorBy, legendValues) => {
  const [newDemes, maxDemeCount] = demeData ?
    updateDemeDataColAndVis(demeData, demeIndices, nodes, visibility, geoResolution, nodeColors, pieChart, colorBy, legendValues) :
    [demeData, previousMaxDemeCount];
  const newTransmissions = (transmissionData && transmissionData.length) ?
    updateTransmissionDataColAndVis(transmissionData, transmissionIndices, nodes, visibility, geoResolution, nodeColors) :
    transmissionData;
  return {newDemes, maxDemeCount, newTransmissions};
};

/* ********************
**********************
ZOOM LEVEL CHANGE
**********************
********************* */

export const updateDemeDataLatLong = (demeData, map) => {

  // interchange for all demes
  return _map(demeData, (d) => {
    d.coords = leafletLatLongToLayerPoint(d.latitude, d.longitude, map);
    return d;
  });

};

export const updateTransmissionDataLatLong = (transmissionData, map) => {

  const transmissionDataCopy = transmissionData.slice(); /* basically, instead of _.map() since we're not mapping over the data we're mutating */

  // interchange for all transmissions
  transmissionDataCopy.forEach((transmission) => {
    transmission.originCoords = leafletLatLongToLayerPoint(transmission.originLatitude, transmission.originLongitude, map);
    transmission.destinationCoords = leafletLatLongToLayerPoint(transmission.destinationLatitude, transmission.destinationLongitude, map);
    transmission.bezierCurve = constructBcurve(
      transmission.originCoords,
      transmission.destinationCoords,
      transmission.extend
    );
  });

  return transmissionDataCopy;

};
