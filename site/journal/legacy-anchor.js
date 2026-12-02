const oldAnchor = /^#(?:browse-|series-)(k\d{3})$/i.exec(location.hash);
if (oldAnchor) {
  import('/assets/owner/journal-series.js').then(({identifySeries,familySlug}) => {
    const id = identifySeries(oldAnchor[1]);
    if (id) location.replace('/series/' + location.search + '#browse-' + familySlug(id));
  });
} 
