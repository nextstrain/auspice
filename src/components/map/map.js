import React from "react";
import PropTypes from 'prop-types';
import { connect } from "react-redux";
import { withTranslation } from "react-i18next";
import leaflet from "leaflet";
import { GestureHandling } from "leaflet-gesture-handling";
import "leaflet/dist/leaflet.css";
import "leaflet-gesture-handling/dist/leaflet-gesture-handling.css";
import 'maplibre-gl/dist/maplibre-gl.css';
import '@maplibre/maplibre-gl-leaflet';
import _min from "lodash/min";
import _max from "lodash/max";
import { select } from "d3-selection";
import 'd3-transition';
import Card from "../framework/card";
import { setupDemeRadius, drawDemesAndTransmissions, updateOnMoveEnd, updateVisibility } from "./mapHelpers";
import {
  createDemeAndTransmissionData,
  updateDemeAndTransmissionDataColAndVis,
  updateTransmissionDataLatLong,
  updateDemeDataLatLong
} from "./mapHelpersLatLong";
import { htmlToSvg } from "../download/domToSvg";
import { timerStart, timerEnd } from "../../util/perf";
import { tabSingle, darkGrey, lightGrey, infoPanelStyles } from "../../globalStyles";
import ErrorBoundary from "../../util/errorBoundary";
import { getMapTilesSettings } from "../../util/globals";
import Legend from "../legend/legend";
import HoverPanel from "../hoverPanel/hoverPanel";
import { InfoLine } from "../tree/infoPanels/hover";
import "../../css/mapbox.css"; // controls the rendering of the mapbox logo (optional; toggled on via customisations)

/* global L */
// L is global in scope and placed by leaflet()
@connect((state) => {
  return {
    // datasetGuid: state.tree.datasetGuid,
    absoluteDateMin: state.controls.absoluteDateMin,
    absoluteDateMax: state.controls.absoluteDateMax,
    treeVersion: state.tree.version,
    treeLoaded: state.tree.loaded,
    nodes: state.tree.nodes,
    nodeColors: state.tree.nodeColors,
    visibility: state.tree.visibility,
    visibilityVersion: state.tree.visibilityVersion,
    metadata: state.metadata,
    colorScaleVersion: state.controls.colorScale.version,
    map: state.map,
    geoResolution: state.controls.geoResolution,
    mapTriplicate: state.controls.mapTriplicate,
    dateMinNumeric: state.controls.dateMinNumeric,
    dateMaxNumeric: state.controls.dateMaxNumeric,
    panelLayout: state.controls.panelLayout,
    colorBy: state.controls.colorScale.colorBy,
    narrativeMode: state.narrative.display,
    pieChart: (
      !state.controls.colorScale.continuous &&                           // continuous color scale = no pie chart
      state.controls.geoResolution !== state.controls.colorScale.colorBy // geo circles match colorby == no pie chart
    ),
    legendValues: state.controls.colorScale.legendValues,
    showTransmissionLines: state.controls.showTransmissionLines,
    showOnlyPanels: state.controls.showOnlyPanels
  };
})

class Map extends React.Component {
  static propTypes = {
    treeVersion: PropTypes.number.isRequired,
    treeLoaded: PropTypes.bool.isRequired,
    colorScaleVersion: PropTypes.number.isRequired,
    mapContainerId: PropTypes.string /* optional; defaults to "map" (see constructor) */
  }
  constructor(props) {
    super(props);
    /* The DOM id of the Leaflet container. Leaflet (and the d3 overlay, the
     * HoverPanel and the download-SVG helper) look this element up globally by
     * id, so it must be unique when more than one map exists on the page (e.g.
     * several embedded `render()` instances). The full app mounts a single map
     * and relies on the literal "map" id, so that remains the default. */
    this.mapContainerId = props.mapContainerId || "map";
    this.state = {
      map: null,
      d3DOMNode: null,
      d3elems: null,
      responsive: null,
      demeData: null,
      transmissionData: null,
      demeIndices: null,
      transmissionIndices: null,
      userHasInteractedWithMap: false,
      tilesSettings: getMapTilesSettings(),
      hoverData: null // data for the <HoverPanel>, or null when nothing hovered
    };
    // https://github.com/yannickcr/eslint-plugin-react/blob/master/docs/rules/jsx-no-bind.md#es6-classes
    this.fitMapBoundsToData = this.fitMapBoundsToData.bind(this);
    this.handleHover = this.handleHover.bind(this);
  }

  /**
   * Called by the d3 mouseover/mouseout handlers on an individual deme's arc or circle.
   * Used to set or clear the data driving the <HoverPanel>.
   */
  handleHover(hoverInfo) {
    if (!hoverInfo) {
      this.setState({hoverData: null});
      return;
    }
    const {demeName, demeCount, arcName, arcCount, x, y} = hoverInfo;
    this.setState({hoverData: {demeName, demeCount, arcName, arcCount, mouseX: x, mouseY: y}});
  }

  UNSAFE_componentWillMount() {
    if (!window.L) {
      leaflet(); /* this sets up window.L */
    }
    if (!window.L.getMapSvg) {
      /* Convert the on-screen map into SVG markup for the "download SVG" feature. We read the
       * live map container back via the shared htmlToSvg() converter rather than re-implementing
       * its layout: the WebGL basemap <canvas> is rasterised to a PNG <image> (hence the
       * preserveDrawingBuffer flag on the GL layer), and the d3 demes/transmissions overlay —
       * already an <svg> — is inlined as native vector. Document order gives the right z-order
       * (basemap tiles below, demes above). The zoom controls are on-screen chrome, so skip them. */
      window.L.getMapSvg = (loadendCallback) => {
        const emit = () => {
          const {width, height, markup} = htmlToSvg(this.state.map.getContainer(), {
            skip: (el) => el.classList && el.classList.contains("leaflet-control-container")
          });
          loadendCallback({mapSvg: markup, mapDimensions: {x: width, y: height}});
        };
        /* MapLibre renders lazily into the (preserved) WebGL buffer, so reading the basemap
         * canvas back at an arbitrary moment can catch an incomplete, background-only frame
         * (the grey map we used to get). Force a fresh paint and read inside the next render,
         * with a timeout fallback so a download always completes. */
        const glMap = this.glLayer && this.glLayer.getMaplibreMap();
        if (glMap) {
          let captured = false;
          const capture = () => { if (captured) return; captured = true; emit(); };
          glMap.once("render", capture);
          glMap.triggerRepaint();
          window.setTimeout(capture, 1000);
        } else {
          console.warn("[SVG export] MapLibre GL map unavailable; the basemap may be blank");
          emit();
        }
      };
    }
  }
  componentDidMount() {
    this.maybeChangeSize(this.props);
    const removed = this.maybeRemoveAllDemesAndTransmissions(this.props); /* geographic resolution just changed (ie., country to division), remove everything. this change is upstream of maybeDraw */
    // TODO: if demes are color blended circles, updating rather than redrawing demes would do
    if (!removed) {
      this.maybeUpdateDemesAndTransmissions(this.props); /* every time we change something like colorBy */
    }
    this.maybeInvalidateMapSize(this.props);
  }
  UNSAFE_componentWillReceiveProps(nextProps) {
    this.modulateInterfaceForNarrativeMode(nextProps);
    this.maybeChangeSize(nextProps);
    const removed = this.maybeRemoveAllDemesAndTransmissions(nextProps); /* geographic resolution just changed (ie., country to division), remove everything. this change is upstream of maybeDraw */
    // TODO: if demes are color blended circles, updating rather than redrawing demes would do
    if (!removed) {
      this.maybeUpdateDemesAndTransmissions(nextProps); /* every time we change something like colorBy */
    }
    this.maybeInvalidateMapSize(nextProps);
  }
  componentDidUpdate(prevProps) {
    if (this.props.nodes === null) { return; }
    this.maybeCreateLeafletMap(); /* puts leaflet in the DOM, only done once */
    this.maybeSetupD3DOMNode(); /* attaches the D3 SVG DOM node to the Leaflet DOM node, only done once */
    this.maybeDrawDemesAndTransmissionsAndMoveMap(prevProps); /* it's the first time, or they were just removed because we changed dataset or colorby or resolution */
  }
  maybeInvalidateMapSize(nextProps) {
    /* when we procedurally change the size of the card, for instance, when we swap from grid to full */
    if (this.state.map && (this.props.width !== nextProps.width || this.props.height !== nextProps.height)) {
      // first, clear any existing timeout
      if (this.map_timeout) {
        window.clearTimeout(this.map_timeout);
      }
      // delay to resize map (when complete, narrative will re-focus map on data)
      this.map_timeout = window.setTimeout(
        this.invalidateMapSize.bind(this),
        this.props.narrativeMode ? 100 : 750
      );
    }
  }
  invalidateMapSize() {
    this.state.map.invalidateSize();
  }
  maybeCreateLeafletMap() {
    /* first time map, this sets up leaflet */
    if (this.props.metadata.loaded && !this.state.map && document.getElementById(this.mapContainerId)) {
      this.createMap();
    }
  }
  maybeChangeSize(nextProps) {
    if (this.props.width !== nextProps.width ||
      this.props.height !== nextProps.height ||
      !this.state.responsive ||
      this.props.treeVersion !== nextProps.treeVersion // treeVersion change implies tree is ready (modified by the same action)
    ) {
      /* This is stored in state because it's used by both the map and the d3 overlay */
      this.setState({responsive: {width: nextProps.width, height: nextProps.height}});
    }
  }
  maybeSetupD3DOMNode() {
    if (
      this.state.map &&
      this.state.responsive &&
      !this.state.d3DOMNode
    ) {
      const d3DOMNode = select(`#${this.mapContainerId} svg`).attr("id", "d3DemesTransmissions");
      this.setState({d3DOMNode});
    }
  }
  modulateInterfaceForNarrativeMode(nextProps) {
    if (this.props.narrativeMode === nextProps.narrativeMode || !this.state.map) return;
    if (nextProps.narrativeMode) {
      L.zoomControlButtons.remove();
      this.state.map.dragging.disable();
      this.state.map.doubleClickZoom.disable();
    } else {
      L.zoomControlButtons = L.control.zoom({position: "bottomright"}).addTo(this.state.map);
      this.state.map.dragging.enable();
      this.state.map.doubleClickZoom.enable();
    }
  }

  maybeDrawDemesAndTransmissionsAndMoveMap(prevProps) {
    const mapIsDrawn = !!this.state.map;
    const allDataPresent = !!(this.props.metadata.loaded && this.props.treeLoaded && this.state.responsive && this.state.d3DOMNode);
    const demesTransmissionsNotComputed = !this.state.demeData && !this.state.transmissionData;
    /* if at any point we change dataset and app doesn't remount, we'll need these again */
    // const newColorScale = this.props.colorScale.version !== prevProps.colorScale.version;
    // const newGeoResolution = this.props.geoResolution !== prevProps.geoResolution;
    // const initialVisibilityVersion = this.props.visibilityVersion === 1; /* see tree reducer, we set this to 1 after tree comes back */
    // const newVisibilityVersion = this.props.visibilityVersion !== prevProps.visibilityVersion;

    if (mapIsDrawn && allDataPresent && demesTransmissionsNotComputed) {
      timerStart("drawDemesAndTransmissions");
      /* data structures to feed to d3 latLongs = { tips: [{}, {}], transmissions: [{}, {}] } */

      const {demeData, transmissionData, demeIndices, transmissionIndices, maxDemeCount} = createDemeAndTransmissionData(
        this.props.nodes,
        this.props.visibility,
        this.props.geoResolution,
        this.props.nodeColors,
        this.props.mapTriplicate,
        this.props.metadata,
        this.state.map,
        this.props.pieChart,
        this.props.legendValues,
        this.props.colorBy,
        this.props.showTransmissionLines,
        this.props.dispatch
      );

      /* Now that the d3 data is created (not yet drawn) we can compute map bounds & move as appropriate */
      this.moveMapAccordingToData({
        geoResolutionChanged: prevProps.geoResolution !== this.props.geoResolution,
        visibilityChanged: prevProps.visibility !== this.props.visibility,
        demeData,
        demeIndices
      });

      // const latLongs = this.latLongs(demeData, transmissionData); /* no reference stored, we recompute this for now rather than updating in place */

      const demeRadiusFn = setupDemeRadius(this.props.nodes)
      
      const d3elems = drawDemesAndTransmissions(
        demeData,
        demeRadiusFn,
        transmissionData,
        this.state.d3DOMNode,
        this.props.dateMinNumeric,
        this.props.dateMaxNumeric,
        this.props.pieChart,
        this.props.geoResolution,
        this.props.dispatch,
        this.handleHover,
      );

      // don't redraw on every rerender - need to separately handle virus change redraw
      this.setState({
        boundsSet: true,
        d3elems,
        demeData,
        maxDemeCount,
        demeRadiusFn,
        transmissionData,
        demeIndices,
        transmissionIndices
      });
      timerEnd("drawDemesAndTransmissions");
    }
  }
  /**
   * removing demes & transmissions, both from the react state & from the DOM.
   * They will be created from scratch (& rendered) by `this.maybeDrawDemesAndTransmissionsAndMoveMap`
   * This is done when
   *    (a) the dataset has changed
   *    (b) the geo resolution has changed (new transmissions, new deme locations)
   *    (c) we change colorBy -- mainly as the `demeData` structure is different both
   *        pie charts vs circles, and also between different pie charts (different num of slices)
   *
   * Note: we do not modify `state.boundsSet` to stop the map resetting position
   */
  maybeRemoveAllDemesAndTransmissions(nextProps) {
    const mapIsDrawn = !!this.state.map;
    const geoResolutionChanged = this.props.geoResolution !== nextProps.geoResolution;
    const transmissionLinesToggleChanged = this.props.showTransmissionLines !== nextProps.showTransmissionLines;
    const dataChanged = (!nextProps.treeLoaded || this.props.treeVersion !== nextProps.treeVersion);
    const colorByChanged = (nextProps.colorScaleVersion !== this.props.colorScaleVersion);
    if (mapIsDrawn && (geoResolutionChanged || dataChanged || colorByChanged || transmissionLinesToggleChanged)) {
      if (this.state.d3DOMNode) {
        const svgNode = this.state.d3DOMNode.node();
        while (svgNode && svgNode.firstChild) {
          svgNode.removeChild(svgNode.firstChild);
        }
      }
      this.setState({
        d3elems: null,
        demeData: null,
        transmissionData: null,
        demeIndices: null,
        transmissionIndices: null
      });
      return true;
    }
    return false;
  }
  respondToLeafletEvent(leafletEvent) {
    if (leafletEvent.type === "moveend") { /* zooming and panning */

      /* Movend: Fired when the center of the map stops changing (e.g. user stopped dragging the map). */
      /* Note - this method is triggered when the map sets up and is essential
      for moving the d3 elements to their correct positions. It is later
      triggered on pan / zoom (as you'd expect) */

      if (!this.state.demeData || !this.state.transmissionData) {
        /* this seems to happen when the data takes a particularly long time to create.
        and the map is ready before the data (??). It's imperative that this method runs
        so if the data's not ready yet we try to rerun it after a short time.
        This could be improved */
        this.leaflet_event_timeout = window.setTimeout(() => this.respondToLeafletEvent(leafletEvent), 50);
        return;
      }

      const newDemes = updateDemeDataLatLong(this.state.demeData, this.state.map);
      const newTransmissions = updateTransmissionDataLatLong(this.state.transmissionData, this.state.map);
      updateOnMoveEnd(
        newDemes,
        newTransmissions,
        this.state.d3elems,
        this.props.dateMinNumeric,
        this.props.dateMaxNumeric,
        this.props.pieChart
      );
      this.setState({demeData: newDemes, transmissionData: newTransmissions});
    }
  }
  getGeoRange(demeData, demeIndices) {
    const latitudes = [];
    const longitudes = [];

    /* Loop through the different demes and, if they are in view (i.e. their `count` > 0)
    then add their lat-longs to the the respective arrays */
    this.props.metadata.geoResolutions.forEach((geoData) => {
      if (geoData.key === this.props.geoResolution) {
        const demeToLatLongs = geoData.demes;
        Object.keys(demeToLatLongs).forEach((deme) => {
          if (!demeIndices || !demeData || !demeIndices[deme]) {
            /* include them all */
            latitudes.push(demeToLatLongs[deme].latitude);
            longitudes.push(demeToLatLongs[deme].longitude);
          } else {
            demeIndices[deme].forEach((demeIdx) => {
              if (demeData[demeIdx] && demeData[demeIdx].count > 0) {
                latitudes.push(demeToLatLongs[deme].latitude);
                longitudes.push(demeToLatLongs[deme].longitude);
              }
            });
          }
        });
      }
    });

    const maxLat = _max(latitudes);
    const minLat = _min(latitudes);
    const maxLng = _max(longitudes);
    const minLng = _min(longitudes);
    const lngRange = (maxLng - minLng) % 360;
    const latRange = (maxLat - minLat);
    const south = _max([-55, minLat - (0.1 * latRange)]);
    const north = _min([70, maxLat + (0.1 * latRange)]);
    const east = _max([-180, minLng - (0.1 * lngRange)]);
    const west = _min([180, maxLng + (0.1 * lngRange)]);

    return [L.latLng(south, west), L.latLng(north, east)];
  }
  /**
   * updates demes & transmissions when redux (tree) visibility or colorScale (i.e. colorBy) has changed
   * returns early if the map or tree isn't ready
   * uses deme & transmission indices for smart (quick) updating
   */
  maybeUpdateDemesAndTransmissions(nextProps) {
    if (!this.state.map || !this.props.treeLoaded || !this.state.d3elems) { return; }
    const visibilityChange = nextProps.visibilityVersion !== this.props.visibilityVersion;
    const haveData = nextProps.nodes && nextProps.visibility && nextProps.geoResolution && nextProps.nodeColors;

    if (!(visibilityChange && haveData)) { return; }

    timerStart("updateDemesAndTransmissions");

    const demeRadiusFn = setupDemeRadius(nextProps.nodes)
    
    if (this.props.geoResolution !== nextProps.geoResolution) {
      /* This `if` statement added as part of https://github.com/nextstrain/auspice/issues/722
       * and should be a prime candidate for refactoring in https://github.com/nextstrain/auspice/issues/735
       */
      const {demeData, transmissionData, demeIndices, transmissionIndices, maxDemeCount} = createDemeAndTransmissionData(
        nextProps.nodes,
        nextProps.visibility,
        nextProps.geoResolution,
        nextProps.nodeColors,
        nextProps.mapTriplicate,
        nextProps.metadata,
        this.state.map,
        nextProps.pieChart,
        nextProps.legendValues,
        nextProps.colorBy,
        nextProps.showTransmissionLines,
        nextProps.dispatch
      );
      const d3elems = drawDemesAndTransmissions(
        demeData,
        demeRadiusFn,
        transmissionData,
        this.state.d3DOMNode,
        nextProps.dateMinNumeric,
        nextProps.dateMaxNumeric,
        nextProps.pieChart,
        nextProps.geoResolution,
        nextProps.dispatch,
        this.handleHover
      );
      this.setState({
        d3elems,
        demeData,
        maxDemeCount,
        transmissionData,
        demeIndices,
        transmissionIndices
      });
    } else {
      const { newDemes, newTransmissions, maxDemeCount } = updateDemeAndTransmissionDataColAndVis(
        this.state.demeData,
        this.state.transmissionData,
        this.state.demeIndices,
        this.state.transmissionIndices,
        this.state.maxDemeCount,
        nextProps.nodes,
        nextProps.visibility,
        nextProps.geoResolution,
        nextProps.nodeColors,
        nextProps.pieChart,
        nextProps.colorBy,
        nextProps.legendValues
      );
      updateVisibility(
        /* values just updated in earlier function calls */
        newDemes,
        demeRadiusFn,
        newTransmissions,
        /* we already have all this */
        this.state.d3elems,
        nextProps.dateMinNumeric,
        nextProps.dateMaxNumeric,
        nextProps.pieChart,
      );

      this.moveMapAccordingToData({
        geoResolutionChanged: false,
        visibilityChanged: nextProps.visibility !== this.props.visibility,
        demeData: newDemes,
        demeIndices: this.state.demeIndices
      });

      this.setState({
        demeData: newDemes,
        maxDemeCount,
        demeRadiusFn,
        transmissionData: newTransmissions
      });
    }
    timerEnd("updateDemesAndTransmissions");
  }

  getInitialBounds() {
    let southWest;
    let northEast;

    /* initial map bounds */
    if (this.props.mapTriplicate) {
      southWest = L.latLng(-70, -360);
      northEast = L.latLng(80, 360);
    } else {
      southWest = L.latLng(-70, -180);
      northEast = L.latLng(80, 180);
    }

    const bounds = L.latLngBounds(southWest, northEast);

    return bounds;
  }

  createMap() {

    const zoom = 2;
    const center = [0, 0];

    /* *****************************************
    GET LEAFLET IN THE DOM
    **************************************** */

    L.Map.addInitHook("addHandler", "gestureHandling", GestureHandling);

    /** We hardcode the Leaflet (i.e. viewport) zoom min/max here - 14 is plenty for phylogeo.
     * Note that the styles (i.e. the tile provider) defines its own minzoom/maxzoom. Since
     * we are rendering vector tiles, if maxzoom < 14 we'll still be able to zoom in to 14
     * we'll just lose some detail as the higher-reslution (vector) tiles won't be fetched.
     *
     * Note also that leaflet zoom levels (256px frame) may be off-by-one compared to the
     * tile providers zoom levels (512px frame).
     */
    const map = L.map(this.mapContainerId, {
      center: center,
      zoom: zoom,
      gestureHandling: true,
      maxBounds: this.getInitialBounds(),
      minZoom: 1,
      maxZoom: 14,
      zoomSnap: 0.5,
      zoomControl: false,
      doubleClickZoom: !this.props.narrativeMode
    });

    map.getRenderer(map).options.padding = 2;

    const token = this.state.tilesSettings.accessToken;
    const glLayer = L.maplibreGL({
      // Keep the WebGL drawing buffer readable so the "download SVG" feature can rasterise the
      // basemap via canvas.toDataURL(); without this the read-back is blank. The map is
      // essentially static, so the cost of forgoing the buffer-swap optimisation is negligible.
      preserveDrawingBuffer: true,
      style: this.state.tilesSettings.style,
      // Provider-agnostic request rewriting. Any provider-proprietary URLs (e.g. Mapbox's
      // mapbox:// protocol) are expected to already be resolved within the style document;
      // see scripts/transform-mapbox-style-json.js for an example.
      transformRequest: (url) => {
        // Upgrade insecure URLs (e.g. Mapbox's TileJSON references tile URLs over http://).
        let next = url.startsWith('http://') ? `https://${url.slice('http://'.length)}` : url;
        // Substitute the access token into URLs that template it. The placeholder is the token
        // value only — the surrounding query param (?access_token=, ?key=, …) comes from the
        // provider's own URL structure — so this works regardless of tile provider.
        if (token) next = next.replaceAll('<ACCESS_TOKEN>', token);
        return {url: next};
      },
      attribution: this.state.tilesSettings.attribution || ''
    }).addTo(map);

    // DEV: log the tile zoom vs the MapLibre GL zoom on every zoom change. Leaflet uses a 256px
    // tile frame and MapLibre a 512px one, so the GL zoom is ~1 below the Leaflet zoom; the tile
    // zoom actually fetched is floor(gl zoom) clamped to the source's maxzoom.
    if (process.env.NODE_ENV !== 'production') {
      map.on('zoomend', () => {
        const leafletZoom = map.getZoom();
        const glZoom = glLayer.getMaplibreMap().getZoom();
        // eslint-disable-next-line no-console
        console.log(`[map zoom] leaflet=${leafletZoom.toFixed(2)} maplibreGL=${glZoom.toFixed(2)} tileZoom=${Math.floor(glZoom)}`);
      });
    }

    if (!this.props.narrativeMode) {
      L.zoomControlButtons = L.control.zoom({position: "bottomright"}).addTo(map);
    }

    if (this.state.tilesSettings.mapboxWordmark) {
      const Wordmark = L.Control.extend({
        onAdd: function onAdd() {
          const wordmark = L.DomUtil.create('a', 'mapbox-wordmark');
          wordmark.href = "http://mapbox.com/about/maps";
          wordmark.target = "_blank";
          return wordmark;
        }
      });
      (new Wordmark({position: 'bottomleft'})).addTo(map);
    }

    /* keep a handle on the GL layer so the SVG export can reach MapLibre's map/canvas */
    this.glLayer = glLayer;

    /* Set up leaflet events */
    map.on("moveend", this.respondToLeafletEvent.bind(this));
    map.on("resize", () => {
      if (this.props.narrativeMode) {
        this.fitMapBoundsToData(this.state.demeData, this.state.demeIndices);
      }
    });

    this.setState({map});
  }

  maybeCreateMapDiv() {
    let container = null;
    if (this.state.responsive) {
      container = (
        <div style={{position: "relative"}}>
          <div
            onClick={() => {this.setState({userHasInteractedWithMap: true});}}
            id={this.mapContainerId}
            style={{
              height: this.state.responsive.height,
              width: this.state.responsive.width
            }}
          />
          {this.state.hoverData &&
            <HoverPanel mouseX={this.state.hoverData.mouseX} mouseY={this.state.hoverData.mouseY} containerId={this.mapContainerId}>
              <div style={infoPanelStyles.tooltipHeading}>
                {this.state.hoverData.demeName}
              </div>
              <InfoLine name="Number of tips:" value={this.state.hoverData.demeCount}/>
              {this.state.hoverData.arcName !== undefined &&
                <InfoLine name={`${this.state.hoverData.arcName}:`} value={this.state.hoverData.arcCount}/>
              }
            </HoverPanel>
          }
        </div>
      );
    }
    return container;
  }
  moveMapAccordingToData({geoResolutionChanged, visibilityChanged, demeData, demeIndices}) {
    /* Given d3 data (may not be drawn) we can compute map bounds & move as appropriate */
    if (!this.state.boundsSet) {
      /* we are doing the initial render -> set map to the range of the data in view */
      /* P.S. This is how upon initial loading the map zooms into the data */
      this.fitMapBoundsToData(demeData, demeIndices);
      return;
    }

    if (geoResolutionChanged || visibilityChanged) {
      /* changed visiblity (e.g. filters applied) in narrative mode => reset view */
      if (this.props.narrativeMode) {
        this.state.map.fire("resize");
      } else if (!this.state.userHasInteractedWithMap) {
        this.fitMapBoundsToData(demeData, demeIndices);
      }
    }
  }
  getMaxZoomForFittingMapToData() {
    /* To avoid setting the bounds too small (e.g. if restricted to one country
      then we don't want to be at maximum zoom) we use hardcoded zoom levels which
      depend on the geo resolution. In the future these may be settable via the dataset
      JSON. Note that this does not change the max zoom level available when interacting
      with the map. See https://leafletjs.com/examples/zoom-levels/ for what a zoom
      level represents. */
    switch (this.props.geoResolution.toLowerCase()) {
      case "region":
        return 4;
      case "country":
        return 5; // works well for "big" countries like USA / China but less well for the 13-16 EBOV data
      case "state":
        return 7; // designed around US states
      case "city":
        return 12;
      case "block":
        return 14; // designed around the basel-flu data
      default:
        return 8;
    }
  }
  fitMapBoundsToData(demeData, demeIndices) {
    // first, clear any existing timeout
    if (this.bounds_timeout) {
      window.clearTimeout(this.bounds_timeout);
    }
    // delay to change map bounds
    this.bounds_timeout = window.setTimeout(
      (map) => {
        const SWNE = this.getGeoRange(demeData, demeIndices);
        const maxZoom = this.getMaxZoomForFittingMapToData();
        // window.L available because leaflet() was called in UNSAFE_componentWillMount
        map.fitBounds(window.L.latLngBounds(SWNE[0], SWNE[1]), {maxZoom});
      },
      this.props.narrativeMode ? 100 : 750,
      this.state.map
    );
  }
  getStyles = () => {
    const activeResetZoomButton = true;
    return {
      resetZoomButton: {
        zIndex: 100,
        position: "absolute",
        right: 5,
        top: 0,
        cursor: activeResetZoomButton ? "pointer" : "auto",
        color: activeResetZoomButton ? darkGrey : lightGrey
      }
    };
  };
  render() {
    const { t } = this.props;
    const styles = this.getStyles();
    const transmissionsExist = this.state.transmissionData && this.state.transmissionData.length;
    // clear layers - store all markers in map state https://github.com/Leaflet/Leaflet/issues/3238#issuecomment-77061011
    return (
      <Card center infocard={this.props.showOnlyPanels} title={transmissionsExist ? t("Transmissions") : t("Geography")}>
        {this.props.legend && this.state.demeRadiusFn && <ErrorBoundary>
          <Legend
            legendPlacement={this.props.metadata.legendPlacements.map}
            width={this.props.width}
            height={this.props.height}
            sections={{...this.props.legend}}
            maxDemeCount={this.state.maxDemeCount}
            demeRadiusFn={this.state.demeRadiusFn}
          />
        </ErrorBoundary>}
        {this.maybeCreateMapDiv()}
        {this.props.narrativeMode ? null : (
          <button
            style={{...tabSingle, ...styles.resetZoomButton}}
            onClick={() => {
              this.fitMapBoundsToData(this.state.demeData, this.state.demeIndices);
              this.setState({userHasInteractedWithMap: false});
            }}
          >
            {t("reset zoom")}
          </button>
        )}
      </Card>
    );
  }
  componentWillUnmount() {
    /* Cancel pending work which would otherwise run against a removed map */
    window.clearTimeout(this.map_timeout);
    window.clearTimeout(this.bounds_timeout);
    window.clearTimeout(this.leaflet_event_timeout);
    if (!this.state.map) return; // e.g. unmounted before the map was created
    /* Detach our handlers first: `remove()` stops any pan animation, which can
    fire "moveend" while the map is being torn down. */
    this.state.map.off("moveend");
    this.state.map.off("resize");
    /* `remove()` destroys the Leaflet map: its layers (including the MapLibre
    basemap), its handlers, and the listeners it adds to `window` and
    `document` (e.g. for resizing). Without this they outlive the component,
    which matters when Auspice is embedded in a page which outlives it. */
    this.state.map.remove();
  }
}

const WithTranslation = withTranslation()(Map);
export default WithTranslation;
