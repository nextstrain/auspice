import React, { Suspense, lazy } from "react";
import { connect } from "react-redux";
import styled from 'styled-components';
import Collapsible from "react-collapsible";
import { withTranslation } from "react-i18next";
import {FaAngleUp, FaAngleDown} from "react-icons/fa";
import { dataFont } from "../../globalStyles";
import Flex from "./flex";
import { applyFilter } from "../../actions/tree";
import { isValueValid, genericFooterDescription } from "../../util/globals";
import { SimpleFilter } from "../info/filterBadge";

const MarkdownDisplay = lazy(() => import("../markdownDisplay"));

const FooterStyles = styled.div`
  margin-left: 30px;
  padding-bottom: 0px;
  font-family: ${dataFont};
  font-size: 15px;
  font-weight: 300;
  color: rgb(136, 136, 136);
  line-height: 1.4;

  p {
    font-weight: 300;
  }

  ol {
    font-weight: 300;
  }

  ul {
    font-weight: 300;
  }

  h1 {
    font-weight: 700;
    font-size: 2.50em;
    margin: 0.2em 0;
  }

  h2 {
    font-weight: 600;
    font-size: 2.15em;
    margin: 0.2em 0;
  }

  h3 {
    font-weight: 500;
    font-size: 1.70em;
    margin: 0.2em 0;
  }

  h4 {
    font-weight: 500;
    font-size: 1.25em;
    margin: 0.1em 0;
  }

  h5 {
    font-weight: 500;
    font-size: 1.0em;
    margin: 0.1em 0;
  }

  h6 {
    font-weight: 500;
    font-size: 0.85em;
    margin: 0.1em 0;
  }

  // Style for code block
  pre {
    padding: 16px;
    overflow: auto;
    font-size: 85%;
    line-height: 1.45;
    background-color: #f6f8fa;
    border-radius: 3px;
  }

  // Code within code block
  pre code {
    padding: 0;
    margin: 0;
    overflow: visible;
    font-size: 100%;
    line-height: inherit;
    word-wrap: normal;
    background-color: initial;
    border: 0;
  }

  // Inline code
  p code {
    padding: .2em .4em;
    margin: 0;
    font-size: 85%;
    background-color: rgba(27,31,35,.05);
    border-radius: 3px;
  }

  .line {
    margin-top: 15px;
    margin-bottom: 15px;
    border-bottom: 1px solid #CCC;
  }

  .acknowledgments {
    margin-top: 10px;
  }

  .filterList {
    margin-top: 10px;
    line-height: 1.0;
  }

  .imageContainer {
    display: flex;
    justify-content: center;
    align-items: center;
    flex-wrap: wrap;
  }

  img {
    margin-left: 30px;
    margin-right: 30px;
    margin-top: 2px;
    margin-bottom: 2px;
  }

  table {
    font-weight: 300;
    margin-bottom: 1rem;

    th,
    td {
      text-align: left;
      padding: 0.45rem;
      vertical-align: top;
      border-top: 1px solid #dee2e6;
    }

    thead th {
      vertical-align: bottom;
      border-bottom: 2px solid #dee2e6;
    }

    tbody + tbody {
      border-top: 2px solid #dee2e6;
    }
  }

`;

/**
 * Most (?) datasets contain a description (markdown format) to be rendered in the footer.
 * If it's not set, then we use a generic paragraph of text.
 */
export function FooterDescription({ md }) {
  if (md) {
    return (
      <Suspense fallback={<div />}>
        { /* Note: placeholder text only rendered if `md` is not a string */ }
        <MarkdownDisplay
          className="acknowledgments"
          mdstring={md}
          placeholder="Error: The dataset's description wasn't correctly formatted as a markdown string"
        />
      </Suspense>
    );
  }
  return (
    <div>{genericFooterDescription}</div>
  );
}

const dispatchFilter = (dispatch, activeFilters, key, value) => {
  const activeValuesOfFilter = (activeFilters[key] || []).map((f) => f.value);
  const mode = activeValuesOfFilter.indexOf(value) === -1 ? "add" : "remove";
  dispatch(applyFilter(mode, key, [value]));
};

const removeFiltersButton = (dispatch, filterNames, outerClassName, label) => (
  <SimpleFilter
    active
    extraStyles={{float: "right", margin: "0px 4px"}}
    onClick={() => {filterNames.forEach((n) => dispatch(applyFilter("set", n, [])));}}
  >
    {label}
  </SimpleFilter>
);

const TitleContainer = styled.div`
  display: flex;
  justify-content: space-between;
  margin: 0px;
  padding: 0px;
`;
const IconContainer = styled.span`
  font-size: 22px;
  font-weight: 500;
`;

const CollapseTitle = ({name, isExpanded=false}) => (
  <TitleContainer>
    {name}
    <IconContainer>{isExpanded ? <FaAngleUp /> : <FaAngleDown />}</IconContainer>
  </TitleContainer>
);

/**
 * Lazily renders the filter chips for a single footer section only once the user
 * expands that section. Avoids mounting tens of thousands of hidden <SimpleFilter>
 * DOM nodes on page load for large trees, without relying on react-collapsible's
 * `lazyRender` prop (which leaves scrollHeight=0 on first open).
 */
class FooterFilterSection extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasBeenOpened: false };
  }

  handleOpening = () => {
    if (!this.state.hasBeenOpened) {
      this.setState({ hasBeenOpened: true });
    }
  };

  render() {
    const { filterName, title, totalStateCount, activeFilters, dispatch } = this.props;
    let body = null;
    if (this.state.hasBeenOpened) {
      const activeSet = new Set(
        (activeFilters[filterName] || []).filter((x) => x.active).map((x) => x.value)
      );
      body = (
        <div className="filterList">
          <Flex wrap="wrap" justifyContent="flex-start" alignItems="center">
            {Array.from(totalStateCount.keys())
              .filter((itemName) => isValueValid(itemName)) // remove invalid values present across the tree
              .sort() // filters are sorted alphabetically
              .map((itemName) => (
                <SimpleFilter
                  key={itemName}
                  active={activeSet.has(itemName)}
                  onClick={() => dispatchFilter(dispatch, activeFilters, filterName, itemName)}
                >
                  <span>
                    {`${itemName} (${totalStateCount.get(itemName)})`}
                  </span>
                </SimpleFilter>
              ))}
          </Flex>
        </div>
      );
    }
    return (
      <div>
        <Collapsible
          triggerWhenOpen={<CollapseTitle name={title} isExpanded />}
          trigger={<CollapseTitle name={title} />}
          triggerStyle={{cursor: "pointer", textDecoration: "none"}}
          transitionTime={100}
          onOpening={this.handleOpening}
        >
          {body}
        </Collapsible>
      </div>
    );
  }
}


@connect((state) => {
  return {
    tree: state.tree,
    totalStateCounts: state.tree.totalStateCounts,
    metadata: state.metadata,
    browserDimensions: state.browserDimensions.browserDimensions,
    activeFilters: state.controls.filters,
    filtersInFooter: state.controls.filtersInFooter
  };
})
class Footer extends React.Component {
  shouldComponentUpdate(nextProps) {
    return (
      this.props.tree.version !== nextProps.tree.version ||
      this.props.totalStateCounts !== nextProps.totalStateCounts ||
      this.props.browserDimensions !== nextProps.browserDimensions ||
      this.props.width !== nextProps.width ||
      this.props.activeFilters !== nextProps.activeFilters ||
      this.props.filtersInFooter !== nextProps.filtersInFooter ||
      this.props.metadata !== nextProps.metadata
    );
  }

  displayFilter(filterName) {
    const { t } = this.props;
    const totalStateCount = this.props.totalStateCounts[filterName];
    if (!totalStateCount) return null;
    const filterTitle = this.props.metadata.colorings[filterName] ? this.props.metadata.colorings[filterName].title : filterName;
    const title = (<div>
      {t("Filter by {{filterTitle}}", {filterTitle: filterTitle}) + ` (n=${totalStateCount.size})`}
      {this.props.activeFilters?.[filterName]?.length ? removeFiltersButton(this.props.dispatch, [filterName], "inlineRight", t("Clear {{filterName}} filter", { filterName: filterName})) : null}
    </div>);
    return (
      <FooterFilterSection
        filterName={filterName}
        title={title}
        totalStateCount={totalStateCount}
        activeFilters={this.props.activeFilters}
        dispatch={this.props.dispatch}
      />
    );
  }

  render() {
    if (!this.props.metadata || !this.props.tree.nodes) return null;
    const width = this.props.width - 30; // need to subtract margin when calculating div width
    return (
      <FooterStyles>
        <div style={{width: width}}>
          <div className='line'/>
          <FooterDescription md={this.props.metadata.description} />
          <div className='line'/>
          {this.props.filtersInFooter.map((name) => (
            <div key={name}>
              {this.displayFilter(name)}
              <div className='line'/>
            </div>
          ))}
        </div>
      </FooterStyles>
    );
  }
}

const WithTranslation = withTranslation()(Footer);
export default WithTranslation;
