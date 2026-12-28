// Pick lists. Edit these to change what the form offers.
const SPECIES = [
  ['Alder, common', 'Alnus glutinosa'], ['Alder, grey', 'Alnus incana'], ['Alder, Italian', 'Alnus cordata'],
  ['Apple', 'Malus domestica'], ['Crab apple', 'Malus sylvestris'],
  ['Ash, common', 'Fraxinus excelsior'], ['Ash, Raywood', "Fraxinus oxycarpa 'Raywood'"], ['Ash, manna', 'Fraxinus ornus'],
  ['Aspen', 'Populus tremula'], ['Beech, common', 'Fagus sylvatica'], ['Beech, copper', 'Fagus sylvatica f. purpurea'],
  ['Birch, silver', 'Betula pendula'], ['Birch, downy', 'Betula pubescens'], ['Birch, Himalayan', 'Betula utilis'],
  ['Blackthorn', 'Prunus spinosa'], ['Box elder', 'Acer negundo'],
  ['Cedar, Atlas', 'Cedrus atlantica'], ['Cedar, deodar', 'Cedrus deodara'], ['Cedar of Lebanon', 'Cedrus libani'],
  ['Cherry, wild', 'Prunus avium'], ['Cherry, bird', 'Prunus padus'], ['Cherry, ornamental', 'Prunus sp.'], ['Cherry laurel', 'Prunus laurocerasus'], ['Cherry plum', 'Prunus cerasifera'],
  ['Cypress, Lawson', 'Chamaecyparis lawsoniana'], ['Cypress, Leyland', 'Cupressus × leylandii'], ['Cypress, Monterey', 'Cupressus macrocarpa'],
  ['Elder', 'Sambucus nigra'], ['Elm, English', 'Ulmus procera'], ['Elm, wych', 'Ulmus glabra'],
  ['Eucalyptus', 'Eucalyptus sp.'], ['Field maple', 'Acer campestre'],
  ['Fir, Douglas', 'Pseudotsuga menziesii'], ['Hawthorn', 'Crataegus monogyna'], ['Hazel', 'Corylus avellana'],
  ['Holly', 'Ilex aquifolium'], ['Hornbeam', 'Carpinus betulus'], ['Horse chestnut', 'Aesculus hippocastanum'],
  ['Larch, European', 'Larix decidua'], ['Lime, common', 'Tilia × europaea'], ['Lime, small-leaved', 'Tilia cordata'], ['Lime, large-leaved', 'Tilia platyphyllos'],
  ['London plane', 'Platanus × hispanica'], ['Maple, Norway', 'Acer platanoides'], ['Maple, silver', 'Acer saccharinum'], ['Maple, Japanese', 'Acer palmatum'],
  ['Monkey puzzle', 'Araucaria araucana'], ['Oak, English', 'Quercus robur'], ['Oak, sessile', 'Quercus petraea'], ['Oak, holm', 'Quercus ilex'], ['Oak, red', 'Quercus rubra'], ['Oak, Turkey', 'Quercus cerris'],
  ['Pear', 'Pyrus communis'], ['Pear, Callery', 'Pyrus calleryana'],
  ['Pine, Scots', 'Pinus sylvestris'], ['Pine, Corsican', 'Pinus nigra subsp. laricio'], ['Pine, Austrian', 'Pinus nigra'],
  ['Poplar, grey', 'Populus × canescens'], ['Poplar, white', 'Populus alba'], ['Poplar, hybrid black', 'Populus × canadensis'], ['Poplar, Lombardy', "Populus nigra 'Italica'"],
  ['Rowan', 'Sorbus aucuparia'], ['Sea buckthorn', 'Hippophae rhamnoides'], ['Spruce, Norway', 'Picea abies'], ['Spruce, Sitka', 'Picea sitchensis'],
  ['Sweet chestnut', 'Castanea sativa'], ['Sycamore', 'Acer pseudoplatanus'], ['Tulip tree', 'Liriodendron tulipifera'],
  ['Walnut', 'Juglans regia'], ['Whitebeam', 'Sorbus aria'], ['Whitebeam, Swedish', 'Sorbus intermedia'],
  ['Willow, crack', 'Salix fragilis'], ['Willow, goat', 'Salix caprea'], ['Willow, weeping', 'Salix × sepulcralis'], ['Willow, white', 'Salix alba'], ['Willow species', 'Salix sp.'],
  ['Yew', 'Taxus baccata'], ['Mixed species', 'Various'], ['Mixed broadleaves', 'Various'], ['Mixed conifers', 'Various']
];
const HEIGHTS = ['0–5m', '5–10m', '10–15m', '15–20m', '20m+'];
const STAGES = ['Young', 'Semi-mature', 'Early-mature', 'Mature', 'Over-mature', 'Veteran'];
const CONDS = ['Good', 'Fair', 'Poor', 'Dead'];
const ZONES = ['High', 'Medium', 'Low'];
const ACCESS = ['Good', 'Restricted', 'None'];
const OWNERS = ['Client', 'Third party', 'Unknown'];
const TARGETS = ['Building', 'Road', 'Footpath', 'Car park', 'Fence', 'Open space', 'Garden', 'Overhead lines', 'Street light/furniture', 'Play area', 'Infrastructure'];
const OBS = {
  root: { label: 'Root / base', none: 'No visible issues or defects', opts: ['Not inspected (access)', 'Fungal fruiting body', 'Root damage', 'Root plate movement', 'Soil cracking or heave', 'Basal decay', 'Girdling root', 'Ivy obscuring base'] },
  trunk: { label: 'Trunk', none: 'No visible issues or defects', opts: ['Cavity', 'Decay on stem', 'Crack or split', 'Included bark union', 'Bleeding or exudate', 'Fungal fruiting body', 'Lean', 'Wound', 'Ivy obscuring stem'] },
  crown: { label: 'Crown', none: 'No visible issues or defects', opts: ['Dead wood', 'Crown dieback', 'Stag headed', 'Hanging or broken branch', 'Sparse foliage', 'Unbalanced crown', 'Crown close to building or structure', 'Epicormic growth', 'Unoccluded pruning wounds', 'Historical crown lift'] },
  pests: { label: 'Pests and diseases', none: 'None observed', opts: ['Ash dieback', 'Honey fungus', 'Horse chestnut leaf miner', 'Bleeding canker', 'Oak processionary moth', 'Phytophthora', 'Dutch elm disease', 'Other (see comment)'] }
};
const TASKS = ['Remove dead wood', 'Crown lift', 'Crown reduce', 'Prune to clear structure', 'Remove branch or limb', 'Re-pollard', 'Fell', 'Fell, leave stump', 'Dismantle to ground level', 'Dismantle and grind stump', 'Monolith', 'Sever ivy', 'Remove ivy', 'Further investigation', 'Other'];
const PRIORITIES = ['Urgent', 'Within 1 month', 'Within 1–3 months', 'Within 3–6 months', 'Within 6–12 months', 'Within 12–18 months'];
