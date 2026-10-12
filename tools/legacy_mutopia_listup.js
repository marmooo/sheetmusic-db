import { dirname } from "@std/path";
import { existsSync, expandGlobSync } from "@std/path";
import { parse } from "node-html-parser";
import AdmZip from "adm-zip";

function getValue(desc, tagName) {
  return desc.getElementsByTagName(tagName)[0].textContent.trim();
}

function fixLink(originalDir, fromFile) {
  const filepath = fromFile.slice(originalDir.length + 1);
  switch (filepath) {
    case "BuxtehudeD/Wv69/BuxWV69/BuxWV69.mid":
      return originalDir + "/BuxtehudeD/Wv69/BuxWV69/BuxWV69_score.mid";
    case "SchmelzerJH/Sonataduodecima/Sonataduodecima.mid":
      return originalDir +
        "/SchmelzerJH/Sonataduodecima/Sonataduodecima_Score.mid";
    case "SchumannR/O124/16-berceuse/16-berceuse-mids.zip":
      return originalDir + "/SchumannR/O124/16-berceuse/16-berceuse.mid";
    default:
      return fromFile;
  }
}

function getComposerInfo(composerId) {
  const info = { composer: "", born: "", died: "" };
  switch (composerId) {
    case "AbtF":
      info.composer = "Franz Wilhelm Abt";
      info.born = "1819";
      info.died = "1885";
      return info;
    case "AdamA":
      info.composer = "Adolphe-Charles Adam";
      info.born = "1803";
      info.died = "1856";
      return info;
    case "AdamsS": //
      info.composer = "Stephen Adams";
      info.born = "1844";
      info.died = "1913";
      return info;
    case "AlbenizIMF":
      info.composer = "Isaac Albéniz";
      info.born = "1860";
      info.died = "1909";
      return info;
    case "AlkanCV":
      info.composer = "Charles-Valentin Alkan";
      info.born = "1813";
      info.died = "1888";
      return info;
    case "AlyabyevA":
      info.composer = "Alexander Alyabyev";
      info.born = "1787";
      info.died = "1851";
      return info;
    case "AmendolaA":
      info.composer = "Andrea Amendola";
      return info;
    case "AndreJ":
      info.composer = "Johann André";
      info.born = "1741";
      info.died = "1799";
      return info;
    case "Anonymous":
      return info;
    case "ArbeauT":
      info.composer = "Thoinot Arbeau";
      info.born = "1520";
      info.died = "1595";
      return info;
    case "ArchangelskyA":
      info.composer = "Alexander Arkhangelsky";
      info.born = "1846";
      info.died = "1924";
      return info;
    case "AriostiOA":
      info.composer = "Attilio Ariosti";
      info.born = "1666";
      info.died = "1729";
      return info;
    case "ArneT":
      info.composer = "Thomas Arne";
      info.born = "1710";
      info.died = "1778";
      return info;
    case "AscherJ":
      info.composer = "Joseph Ascher";
      info.born = "1829";
      info.died = "1869";
      return info;
    case "BachCPE":
      info.composer = "Carl Philipp Emanuel Bach";
      info.born = "1714";
      info.died = "1788";
      return info;
    case "BachJS":
      info.composer = "Johann Sebastian Bach";
      info.born = "1685";
      info.died = "1750";
      return info;
    case "BainJLM":
      info.composer = "James Leith Macbeth Bain";
      info.born = "1860";
      info.died = "1925";
      return info;
    case "BaltzarT":
      info.composer = "Thomas Baltzar";
      info.born = "1630";
      info.died = "1663";
      return info;
    case "BanchieriA":
      info.composer = "Adriano Banchieri";
      info.born = "1568";
      info.died = "1634";
      return info;
    case "BanisterJ":
      info.composer = "John Banister";
      info.born = "1630";
      info.died = "1679";
      return info;
    case "BanksJK":
      info.composer = "J. K. Banks";
      info.born = "1987";
      info.died = "";
      return info;
    case "BarbellaE":
      info.composer = "Emmanuele Barbella";
      info.born = "1718";
      info.died = "1777";
      return info;
    case "BeethovenLv":
      info.composer = "Ludwig van Beethoven";
      info.born = "1770";
      info.died = "1827";
      return info;
    case "BendaJA":
      info.composer = "Georg Benda";
      info.born = "1722";
      info.died = "1795";
      return info;
    case "BenoitP":
      info.composer = "Peter Benoit";
      info.born = "1834";
      info.died = "1901";
      return info;
    case "BishopHR":
      info.composer = "Henry Bishop";
      info.born = "1786";
      info.died = "1855";
      return info;
    case "BizetG":
      info.composer = "Georges Bizet";
      info.born = "1838";
      info.died = "1875";
      return info;
    case "BlissPP":
      info.composer = "Philip Bliss";
      info.born = "1838";
      info.died = "1876";
      return info;
    case "BlumenthalJ":
      info.composer = "Jacques Blumenthal";
      info.born = "1829";
      info.died = "1908";
      return info;
    case "BortnianskyD":
      info.composer = "Dmitry Bortniansky";
      info.born = "1751";
      info.died = "1825";
      return info;
    case "BradburyWB":
      info.composer = "William Batchelder Bradbury";
      info.born = "1816";
      info.died = "1868";
      return info;
    case "BrahmsJ":
      info.composer = "Johannes Brahms";
      info.born = "1833";
      info.died = "1897";
      return info;
    case "BreyC":
      info.composer = "Carter Brey";
      info.born = "1954";
      info.died = "";
      return info;
    case "BrownCJ":
      info.composer = "C. J. Brown";
      info.born = "1947";
      info.died = "2016";
      return info;
    case "BruchM": // TODO: I think composer = arranger.
      info.composer = "Max Bruch";
      info.born = "1838";
      info.died = "1920";
      return info;
    case "BurgmullerJFF":
      info.composer = "Friedrich Burgmüller";
      info.born = "1806";
      info.died = "1874";
      return info;
    case "BuxtehudeD":
      info.composer = "Dieterich Buxtehude";
      info.born = "1637";
      info.died = "1707";
      return info;
    case "CarcassiM":
      info.composer = "Matteo Carcassi";
      info.born = "1792";
      info.died = "1853";
      return info;
    case "CareyH":
      info.composer = "Henry Carey";
      info.born = "1687";
      info.died = "1743";
      return info;
    case "CarulliF":
      info.composer = "Ferdinando Carulli";
      info.born = "1770";
      info.died = "1841";
      return info;
    case "CaudiosoD":
      info.composer = "Domenico Caudioso";
      info.born = "";
      info.died = "";
      return info;
    case "CavalliniE":
      info.composer = "Ernesto Cavallini";
      info.born = "1807";
      info.died = "1874";
      return info;
    case "CecereC":
      info.composer = "Carlo Cecere";
      info.born = "1706";
      info.died = "1761";
      return info;
    case "CeresiniG":
      info.composer = "Giovanni Ceresini";
      info.born = "1584";
      info.died = "1659";
      return info;
    case "ChabrierEA":
      info.composer = "Emmanuel Chabrier";
      info.born = "1841";
      info.died = "1894";
      return info;
    case "CharpentierMA":
      info.composer = "Marc-Antoine Charpentier";
      info.born = "1643";
      info.died = "1704";
      return info;
    case "ChopinFF":
      info.composer = "Frédéric Chopin";
      info.born = "1810";
      info.died = "1849";
      return info;
    case "Claribel":
      info.composer = "Charlotte Alington Barnard";
      info.born = "1830";
      info.died = "1869";
      return info;
    case "ClarkFS":
      info.composer = "Frederick Scotson Clark";
      info.born = "1840";
      info.died = "1883";
      return info;
    case "ClementiM":
      info.composer = "Muzio Clementi";
      info.born = "1752";
      info.died = "1832";
      return info;
    case "CocchiG":
      info.composer = "Gioacchino Cocchi";
      info.born = "1712";
      info.died = "1796";
      return info;
    case "ComeauO":
      info.composer = "Otis Comeau";
      info.born = "1924";
      info.died = "1971";
      return info;
    case "CorelliA":
      info.composer = "Arcangelo Corelli";
      info.born = "1653";
      info.died = "1713";
      return info;
    case "CorneliusP":
      info.composer = "Peter Cornelius";
      info.born = "1824";
      info.died = "1874";
      return info;
    case "CosteN":
      info.composer = "Napoléon Coste";
      info.born = "1805";
      info.died = "1883";
      return info;
    case "CouperinF":
      info.composer = "François Couperin";
      info.born = "1668";
      info.died = "1733";
      return info;
    case "CroftW":
      info.composer = "William Croft";
      info.born = "1678";
      info.died = "1727";
      return info;
    case "CrottiA":
      info.composer = "Arcangelo Crotti";
      info.born = "";
      info.died = "1606";
      return info;
    case "CrugerJ":
      info.composer = "Johann Crüger";
      info.born = "1598";
      info.died = "1662";
      return info;
    case "DandrieuJ":
      info.composer = "Jean-François Dandrieu";
      info.born = "1682";
      info.died = "1738";
      return info;
    case "DebussyC":
      info.composer = "Claude Debussy";
      info.born = "1862";
      info.died = "1918";
      return info;
    case "DelmetP":
      info.composer = "Paul Delmet";
      info.born = "1862";
      info.died = "1904";
      return info;
    case "DiabelliA":
      info.composer = "Anton Diabelli";
      info.born = "1781";
      info.died = "1858";
      return info;
    case "DickinsonCJ":
      info.composer = "Charles John Dickinson";
      info.born = "1822";
      info.died = "1883";
      return info;
    case "DoaneWH":
      info.composer = "William Howard Doane";
      info.born = "1832";
      info.died = "1915";
      return info;
    case "DonizettiG":
      info.composer = "Gaetano Donizetti";
      info.born = "1797";
      info.died = "1848";
      return info;
    case "DoonanSC":
      info.composer = "Stephen Charles Doonan";
      info.born = "1952";
      info.died = "";
      return info;
    case "DowlandJ":
      info.composer = "John Dowland";
      info.born = "1563";
      info.died = "1626";
      return info;
    case "DukasP":
      info.composer = "Paul Abraham Dukas";
      info.born = "1865";
      info.died = "1935";
      return info;
    case "DussekJL":
      info.composer = "Jan Ladislav Dussek";
      info.born = "1760";
      info.died = "1812";
      return info;
    case "DuyseFv":
      info.composer = "Florimond Van Duyse";
      info.born = "1843";
      info.died = "1910";
      return info;
    case "DvorakA":
      info.composer = "Antonín Dvořák";
      info.born = "1841";
      info.died = "1904";
      return info;
    case "DykesJB":
      info.composer = "John Bacchus Dykes";
      info.born = "1823";
      info.died = "1876";
      return info;
    case "EcclesH":
      info.composer = "Henry Eccles";
      info.born = "1670";
      info.died = "1742";
      return info;
    case "EllorJ":
      info.composer = "James Ellor";
      info.born = "1819";
      info.died = "1899";
      return info;
    case "ElveyGJ":
      info.composer = "George Job Elvey";
      info.born = "1816";
      info.died = "1893";
      return info;
    case "EmmettDD":
      info.composer = "Dan Emmett";
      info.born = "1815";
      info.died = "1904";
      return info;
    case "FarinelM":
      info.composer = "Michel Farinel";
      info.born = "1649";
      info.died = "1726";
      return info;
    case "FaureG":
      info.composer = "Gabriel Urbain Fauré";
      info.born = "1845";
      info.died = "1924";
      return info;
    case "FischerJKF":
      info.composer = "Johann Caspar Ferdinand Fischer";
      info.born = "1656";
      info.died = "1746";
      return info;
    case "FosterSC":
      info.composer = "Stephen Foster";
      info.born = "1826";
      info.died = "1864";
      return info;
    case "FranckC":
      info.composer = "César Franck";
      info.born = "1822";
      info.died = "1890";
      return info;
    case "FranzR":
      info.composer = "Robert Franz";
      info.born = "1815";
      info.died = "1892";
      return info;
    case "FriedrichII":
      info.composer = "Friedrich II";
      info.born = "1712";
      info.died = "1786";
      return info;
    case "FrobergerJJ":
      info.composer = "Friedrich II";
      info.born = "1712";
      info.died = "1786";
      return info;
    case "FuchsR":
      info.composer = "Robert Fuchs";
      info.born = "1847";
      info.died = "1927";
      return info;
    case "GabelloneG":
      info.composer = "Gaspare Gabellone";
      info.born = "1727";
      info.died = "1796";
      return info;
    case "GalileiV":
      info.composer = "Vincenzo Galilei";
      info.born = "1520";
      info.died = "1591";
      return info;
    case "GastoldiG":
      info.composer = "Giovanni Giacomo Gastoldi";
      info.born = "1554";
      info.died = "1609";
      return info;
    case "GauntlettHJ":
      info.composer = "Henry Gauntlett";
      info.born = "1805";
      info.died = "1876";
      return info;
    case "GershwinG":
      info.composer = "George Gershwin";
      info.born = "1898";
      info.died = "1937";
      return info;
    case "GervasioGB":
      info.composer = "Giovanni Battista Gervasio";
      info.born = "1725";
      info.died = "1785";
      return info;
    case "GesualdoC":
      info.composer = "Carlo Gesualdo";
      info.born = "1566";
      info.died = "1613";
      return info;
    case "GiardiniFd":
      info.composer = "Felice Giardini";
      info.born = "1716";
      info.died = "1796";
      return info;
    case "GibbonsO":
      info.composer = "Orlando Gibbons";
      info.born = "1583";
      info.died = "1625";
      return info;
    case "GigoutE":
      info.composer = "Eugène Gigout";
      info.born = "1844";
      info.died = "1925";
      return info;
    case "GiordanoG":
      info.composer = "Giuseppe Giordani";
      info.born = "1751";
      info.died = "1798";
      return info;
    case "GiulianiM":
      info.composer = "Mauro Giuliani";
      info.born = "1781";
      info.died = "1829";
      return info;
    case "GiulianoG":
      info.composer = "G. Giuliano";
      info.born = "18th";
      info.died = "18th";
      return info;
    case "GlaserCG":
      info.composer = "Carl Gotthelf Gläser";
      info.born = "1784";
      info.died = "1829";
      return info;
    case "GlazunovA":
      info.composer = "Alexander Glazunov";
      info.born = "1865";
      info.died = "1936";
      return info;
    case "GloverCW":
      info.composer = "Charles William Glover";
      info.born = "1797";
      info.died = "1868";
      return info;
    case "GossJ":
      info.composer = "John Goss";
      info.born = "1800";
      info.died = "1880";
      return info;
    case "GossecFJ":
      info.composer = "François-Joseph Gossec";
      info.born = "1734";
      info.died = "1829";
      return info;
    case "GottschalkLM":
      info.composer = "Louis Moreau Gottschalk";
      info.born = "1829";
      info.died = "1869";
      return info;
    case "GounodC":
      info.composer = "Charles Gounod";
      info.born = "1818";
      info.died = "1893";
      return info;
    case "GrandiA":
      info.composer = "Alessandro Grandi";
      info.born = "1590";
      info.died = "1630";
      return info;
    case "GreatorexHW":
      info.composer = "Henry Wellington Greatorex";
      info.born = "1816";
      info.died = "1858";
      return info;
    case "GreiterM":
      info.composer = "Matthias Greitter";
      info.born = "1495";
      info.died = "1550";
      return info;
    case "GriegE":
      info.composer = "Edvard Grieg";
      info.born = "1843";
      info.died = "1907";
      return info;
    case "GrignyNd":
      info.composer = "Nicolas de Grigny";
      info.born = "1672";
      info.died = "1703";
      return info;
    case "GruberFX":
      info.composer = "Franz Xaver Gruber";
      info.born = "1787";
      info.died = "1863";
      return info;
    case "HandelGF":
      info.composer = "George Frideric Handel";
      info.born = "1685";
      info.died = "1759";
      return info;
    case "HasseJA":
      info.composer = "Johann Adolph Hasse";
      info.born = "1699";
      info.died = "1783";
      return info;
    case "HastingsT":
      info.composer = "Thomas Hastings";
      info.born = "1784";
      info.died = "1872";
      return info;
    case "HattonJ":
      info.composer = "John Warrington Hatton";
      info.born = "1710";
      info.died = "1793";
      return info;
    case "HaydnFJ":
      info.composer = "Joseph Haydn";
      info.born = "1732";
      info.died = "1809";
      return info;
    case "HaydnJM":
      info.composer = "Michael Haydn";
      info.born = "1737";
      info.died = "1806";
      return info;
    case "HildachE":
      info.composer = "Eugen Hildach";
      info.born = "1849";
      info.died = "1924";
      return info;
    case "HolstGT":
      info.composer = "Gustav Holst";
      info.born = "1874";
      info.died = "1934";
      return info;
    case "HoretzkyF":
      info.composer = "Felix Horetzky";
      info.born = "1796";
      info.died = "1870";
      return info;
    case "HorsleyCE":
      info.composer = "Charles Edward Horsley";
      info.born = "1822";
      info.died = "1876";
      return info;
    case "HughesJ":
      info.composer = "John Hughes";
      info.born = "1873";
      info.died = "1932";
      return info;
    case "HullahJ":
      info.composer = "John Pyke Hullah";
      info.born = "1812";
      info.died = "1884";
      return info;
    case "HumperdinckE":
      info.composer = "Engelbert Humperdinck";
      info.born = "1854";
      info.died = "1921";
      return info;
    case "IlievGK":
      info.composer = "Grigor Iliev";
      info.born = "";
      info.died = "";
      return info;
    case "InallsJ":
      info.composer = "Jeremiah Ingalls";
      info.born = "1764";
      info.died = "1838?";
      return info;
    case "Ippolitov-IvanovM":
      info.composer = "Mikhail Ippolitov-Ivanov";
      info.born = "1859";
      info.died = "1935";
      return info;
    case "JamesJ":
      info.composer = "James James";
      info.born = "1832";
      info.died = "1902";
      return info;
    case "JanequinC":
      info.composer = "Clément Janequin";
      info.born = "1485";
      info.died = "1558";
      return info;
    case "JapartJ":
      info.composer = "Jean Japart";
      info.born = "1474";
      info.died = "1507";
      return info;
    case "JarmanT":
      info.composer = "Thomas Jarman";
      info.born = "1776";
      info.died = "1861";
      return info;
    case "JeffreysJ":
      info.composer = "John Jeffreys";
      info.born = "1718";
      info.died = "1798";
      return info;
    case "JohnsonD":
      info.composer = "Daniel Johnson";
      info.born = "";
      info.died = "";
      return info;
    case "JoplinS":
      info.composer = "Scott Joplin";
      info.born = "1868";
      info.died = "1917";
      return info;
    case "JudeWH":
      info.composer = "W. H. Jude";
      info.born = "1851";
      info.died = "1922";
      return info;
    case "KiallmarkGF":
      info.composer = "George Kiallmark";
      info.born = "1804";
      info.died = "1887";
      return info;
    case "KnappPP":
      info.composer = "Phoebe Knapp";
      info.born = "1839";
      info.died = "1908";
      return info;
    case "KnjzeF":
      info.composer = "František Max Kníže";
      info.born = "1784";
      info.died = "1840";
      return info;
    case "KocherC":
      info.composer = "Konrad Kocher";
      info.born = "1786";
      info.died = "1872";
      return info;
    case "KoenigJB":
      info.composer = "Johann Balthasar König";
      info.born = "1691";
      info.died = "1758";
      return info;
    case "KoppraschG":
      info.composer = "Georg Kopprasch";
      info.born = "1800";
      info.died = "1850";
      return info;
    case "KopylovA":
      info.composer = "Alexander Kopylov";
      info.born = "1854";
      info.died = "1911";
      return info;
    case "Kruetzer":
      info.composer = "Rodolphe Kreutzer";
      info.born = "1766";
      info.died = "1831";
      return info;
    case "KuhlauF":
      info.composer = "Friedrich Kuhlau";
      info.born = "1786";
      info.died = "1832";
      return info;
    case "KuhnauJ":
      info.composer = "Johann Kuhnau";
      info.born = "1660";
      info.died = "1722";
      return info;
    case "KuhnelA":
      info.composer = "August Kühnel";
      info.born = "1645";
      info.died = "1700";
      return info;
    case "KumarR":
      info.composer = "Ramana Kumar";
      info.born = "1988";
      info.died = "";
      return info;
    case "LaloE":
      info.composer = "Édouard Lalo";
      info.born = "1823";
      info.died = "1892";
      return info;
    case "LassusOd":
      info.composer = "Orlande de Lassus";
      info.born = "1532";
      info.died = "1594";
      return info;
    case "LeoL":
      info.composer = "Leonardo Leo";
      info.born = "1694";
      info.died = "1744";
      return info;
    case "LisztF":
      info.composer = "Franz Liszt";
      info.born = "1811";
      info.died = "1886";
      return info;
    case "LowryR":
      info.composer = "Robert Lowry";
      info.born = "1826";
      info.died = "1899";
      return info;
    case "LullyJB":
      info.composer = "Jean-Baptiste Lully";
      info.born = "1632";
      info.died = "1687";
      return info;
    case "LutherM":
      info.composer = "Martin Luther";
      info.born = "1483";
      info.died = "1546";
      return info;
    case "MagnenatS":
      info.composer = "Stephane Magnenat";
      info.born = "1980";
      info.died = "";
      return info;
    case "MajorJ":
      info.composer = "John Major";
      info.born = "";
      info.died = "";
      return info;
    case "ManciniF":
      info.composer = "Francesco Mancini";
      info.born = "1672";
      info.died = "1737";
      return info;
    case "MannAH":
      info.composer = "Arthur Henry Mann";
      info.born = "1850";
      info.died = "1929";
      return info;
    case "MarcelloB":
      info.composer = "Benedetto Marcello";
      info.born = "1686";
      info.died = "1739";
      return info;
    case "MarenzioL":
      info.composer = "Luca Marenzio";
      info.born = "1553?";
      info.died = "1599";
      return info;
    case "MarshSB":
      info.composer = "Simeon Butler Marsh";
      info.born = "1798";
      info.died = "1875";
      return info;
    case "MasonL":
      info.composer = "Lowell Mason";
      info.born = "1792";
      info.died = "1872";
      return info;
    case "MatiegkaWT":
      info.composer = "Wenzel Thomas Matiegka";
      info.born = "1773";
      info.died = "1830";
      return info;
    case "MehulEN":
      info.composer = "Étienne Méhul";
      info.born = "1763";
      info.died = "1817";
      return info;
    case "Mendelssohn-BartholdyF":
      info.composer = "Felix Mendelssohn";
      info.born = "1809";
      info.died = "1847";
      return info;
    case "MercadanteS":
      info.composer = "Saverio Mercadante";
      info.born = "1795";
      info.died = "1870";
      return info;
    case "MertzJK":
      info.composer = "Johann Kaspar Mertz";
      info.born = "1806";
      info.died = "1856";
      return info;
    case "MessiterAH":
      info.composer = "Arthur Henry Messiter";
      info.born = "1834";
      info.died = "1916";
      return info;
    case "MethfesselA":
      info.composer = "Albert Methfessel";
      info.born = "1785";
      info.died = "1869";
      return info;
    case "MilanL":
      info.composer = "Luis de Milán";
      info.born = "1500";
      info.died = "1561";
      return info;
    case "MinkusLA":
      info.composer = "Ludwig Minkus";
      info.born = "1826";
      info.died = "1917";
      return info;
    case "MonkWH":
      info.composer = "William Henry Monk";
      info.born = "1823";
      info.died = "1889";
      return info;
    case "MonteverdiC":
      info.composer = "Claudio Monteverdi";
      info.born = "1567";
      info.died = "1643";
      return info;
    case "MooreT":
      info.composer = "Thomas Moore";
      info.born = "1779";
      info.died = "1852";
      return info;
    case "MorelandC":
      info.composer = "Julius C. Moreland";
      info.born = "1844";
      info.died = "1918";
      return info;
    case "MozartWA":
      info.composer = "Wolfgang Amadeus Mozart";
      info.born = "1756";
      info.died = "1791";
      return info;
    case "MuellerAE":
      info.composer = "August Eberhard Müller";
      info.born = "1767";
      info.died = "1817";
      return info;
    case "MuellerW":
      info.composer = "Wenzel Müller";
      info.born = "1767";
      info.died = "1835";
      return info;
    case "MuffatG":
      info.composer = "Georg Muffat";
      info.born = "1653";
      info.died = "1704";
      return info;
    case "MullenJW":
      // This music is posted by Daniel Johnson.
      // title=Afterwards is released (1913) --> expired?
      // https://imslp.org/wiki/Category:Mullen,_John_W. (1884-1924) --> unclear
      // James Reed Miller (1880-1923) --> not expired
      // I think this music is not expired.
      info.composer = "John W. Mullen";
      info.born = "20th";
      info.died = "20th";
      return info;
    case "MurrayJR":
      info.composer = "James Ramsey Murray";
      info.born = "1841";
      info.died = "1905";
      return info;
    case "MussorgskyM":
      info.composer = "Modest Mussorgsky";
      info.born = "1839";
      info.died = "1881";
      return info;
    case "NaujalisJ":
      info.composer = "Juozas Naujalis";
      info.born = "1869";
      info.died = "1934";
      return info;
    case "NeithardtA":
      info.composer = "August Neithardt";
      info.born = "1793";
      info.died = "1861";
      return info;
    case "NeumarkG":
      info.composer = "Georg Neumark";
      info.born = "1621";
      info.died = "1681";
      return info;
    case "NicolaiP":
      info.composer = "Philipp Nicolai";
      info.born = "1556";
      info.died = "1608";
      return info;
    case "NielsenCA":
      info.composer = "Carl Nielsen";
      info.born = "1865";
      info.died = "1931";
      return info;
    case "PachelbelJ":
      info.composer = "Johann Pachelbel";
      info.born = "1653";
      info.died = "1706";
      return info;
    case "PaganiniN":
      info.composer = "Niccolò Paganini";
      info.born = "1782";
      info.died = "1840";
      return info;
    case "PapezikR":
      info.composer = "Radan Papezik";
      info.born = "1974";
      info.died = "";
      return info;
    case "PeaceAL":
      info.composer = "Albert Lister Peace";
      info.born = "1844";
      info.died = "1912";
      return info;
    case "PeaseAH":
      info.composer = "Alfred Pease";
      info.born = "1838";
      info.died = "1882";
      return info;
    case "PejacsevichD":
      info.composer = "Dora Pejačević";
      info.born = "1885";
      info.died = "1923";
      return info;
    case "PergolesiGB":
      info.composer = "Giovanni Battista Pergolesi";
      info.born = "1710";
      info.died = "1736";
      return info;
    case "PezeliusJ":
      info.composer = "Johann Christoph Pezel";
      info.born = "1639";
      info.died = "1694";
      return info;
    case "PleyelIJ":
      info.composer = "Ignaz Pleyel";
      info.born = "1757";
      info.died = "1831";
      return info;
    case "PorporaN":
      info.composer = "Nicola Porpora";
      info.born = "1686";
      info.died = "1768";
      return info;
    case "Powlwheel":
      // title = "Division on a Ground" is 17th music.
      // I think Mr. Powlwheel is an arranger, but it does not affect the copyright term.
      info.composer = "Mr. Powlwheel";
      info.born = "17th";
      info.died = "17th";
      return info;
    case "PresJd":
      info.composer = "Josquin des Prez";
      info.born = "1450?";
      info.died = "1521";
      return info;
    case "PriuliG":
      info.composer = "Giovanni Priuli";
      info.born = "1575";
      info.died = "1626";
      return info;
    case "PurcellH":
      info.composer = "Henry Purcell";
      info.born = "1659";
      info.died = "1695";
      return info;
    case "QuantzJJ":
      info.composer = "Henry Purcell";
      info.born = "1659";
      info.died = "1695";
      return info;
    case "RameauJP":
      info.composer = "Jean-Philippe Rameau";
      info.born = "1683";
      info.died = "1764";
      return info;
    case "Reddings":
      info.composer = "Mr. Reddings";
      info.born = "";
      info.died = "";
      return info;
    case "RednerLH":
      info.composer = "Lewis Redner";
      info.born = "1831";
      info.died = "1908";
      return info;
    case "RegerM":
      info.composer = "Max Reger";
      info.born = "1873";
      info.died = "1916";
      return info;
    case "RiesF":
      info.composer = "Ferdinand Ries";
      info.born = "1784";
      info.died = "1838";
      return info;
    case "Rimsky-KorsakovN":
      info.composer = "Nikolai Rimsky-Korsakov";
      info.born = "1844";
      info.died = "1908";
      return info;
    case "RitterC":
      info.composer = "Christian Ritter";
      info.born = "1645?";
      info.died = "1725?";
      return info;
    case "RoberdayF":
      info.composer = "François Roberday";
      info.born = "1624";
      info.died = "1680";
      return info;
    case "RootGF":
      info.composer = "George Frederick Root";
      info.born = "1820";
      info.died = "1895";
      return info;
    case "RossiniG":
      info.composer = "Gioachino Rossini";
      info.born = "1792";
      info.died = "1868";
      return info;
    case "RoyerJNP":
      info.composer = "Joseph-Nicolas-Pancrace Royer";
      info.born = "1703";
      info.died = "1755";
      return info;
    case "RudorffE":
      info.composer = "Ernst Rudorff";
      info.born = "1840";
      info.died = "1916";
      return info;
    case "Saint-SaensC":
      info.composer = "Camille Saint-Saëns";
      info.born = "1835";
      info.died = "1921";
      return info;
    case "SancesGF":
      info.composer = "Giovanni Felice Sances";
      info.born = "1624?";
      info.died = "1679";
      return info;
    case "SanzG":
      info.composer = "Gaspar Sanz";
      info.born = "1640";
      info.died = "1710";
      return info;
    case "SardainL":
      info.composer = "Ludovic Sardain";
      info.born = "1979";
      info.died = "";
      return info;
    case "SatieE":
      info.composer = "Erik Satie";
      info.born = "1866";
      info.died = "1925";
      return info;
    case "ScarlattiD":
      info.composer = "Domenico Scarlatti";
      info.born = "1685";
      info.died = "1757";
      return info;
    case "ScheidemannH":
      info.composer = "Heinrich Scheidemann";
      info.born = "1595";
      info.died = "1663";
      return info;
    case "SchmelzerJH":
      info.composer = "Johann Heinrich Schmelzer";
      info.born = "1623?";
      info.died = "1680";
      return info;
    case "SchopJ":
      info.composer = "Johann Schop";
      info.born = "1590";
      info.died = "1644";
      return info;
    case "SchreckG":
      info.composer = "Gustav Schreck";
      info.born = "1849";
      info.died = "1918";
      return info;
    case "SchubertF":
      info.composer = "Franz Schubert";
      info.born = "1797";
      info.died = "1828";
      return info;
    case "SchulzJAP":
      info.composer = "Johann Abraham Peter Schulz";
      info.born = "1747";
      info.died = "1800";
      return info;
    case "SchumannR":
      info.composer = "Robert Schumann";
      info.born = "1810";
      info.died = "1856";
      return info;
    case "ScottCHF":
      info.composer = "Clara H. Scott";
      info.born = "1841";
      info.died = "1897";
      return info;
    case "ScriabinA":
      info.composer = "Alexander Scriabin";
      info.born = "1872";
      info.died = "1915";
      return info;
    case "SherwinWF":
      info.composer = "William Fisk Sherwin";
      info.born = "1826";
      info.died = "1888";
      return info;
    case "SidwellA":
      info.composer = "Andrew Sidwell";
      info.born = "1989";
      info.died = "";
      return info;
    case "SilcherF":
      info.composer = "Friedrich Silcher";
      info.born = "1789";
      info.died = "1860";
      return info;
    case "SittH":
      info.composer = "Hans Sitt";
      info.born = "1850";
      info.died = "1922";
      return info;
    case "SmartHT":
      info.composer = "Henry Smart";
      info.born = "1813";
      info.died = "1879";
      return info;
    case "SorF":
      info.composer = "Fernando Sor";
      info.born = "1778";
      info.died = "1839";
      return info;
    case "SousaJP":
      info.composer = "John Philip Sousa";
      info.born = "1854";
      info.died = "1932";
      return info;
    case "Spagnoletti":
      info.composer = "Sigr Spagnoletti";
      info.born = "";
      info.died = "";
      return info;
    case "SpeerD":
      info.composer = "Daniel Speer";
      info.born = "1636";
      info.died = "1707";
      return info;
    case "StainerJ":
      info.composer = "John Stainer";
      info.born = "1840";
      info.died = "1901";
      return info;
    case "StainerJ":
      info.composer = "Franz Strauss";
      info.born = "1822";
      info.died = "1905";
      return info;
    case "StraussF":
      info.composer = "Franz Strauss";
      info.born = "1822";
      info.died = "1905";
      return info;
    case "StraussJJ":
      info.composer = "Johann Strauss II";
      info.born = "1825";
      info.died = "1899";
      return info;
    case "SullivanA":
      info.composer = "Arthur Sullivan";
      info.born = "1842";
      info.died = "1900";
      return info;
    case "SuterH":
      info.composer = "Hermann Suter";
      info.born = "1870";
      info.died = "1926";
      return info;
    case "SzervacA":
      info.composer = "Attila Szervác";
      info.born = "1973";
      info.died = "";
      return info;
    case "TallisT":
      info.composer = "Thomas Tallis";
      info.born = "1505";
      info.died = "1585";
      return info;
    case "TarregaF":
      info.composer = "Francisco Tárrega";
      info.born = "1852";
      info.died = "1909";
      return info;
    case "TchaikovskyPI":
      info.composer = "Pyotr Ilyich Tchaikovsky";
      info.born = "1840";
      info.died = "1893";
      return info;
    case "TelemannGP":
      info.composer = "Georg Philipp Telemann";
      info.born = "1681";
      info.died = "1767";
      return info;
    case "TeschnerM":
      info.composer = "Melchior Teschner";
      info.born = "1584";
      info.died = "1635";
      return info;
    case "TiddemanM":
      info.composer = "Maria Tiddeman";
      info.born = "1837";
      info.died = "1909";
      return info;
    case "TitelouzeJ":
      info.composer = "Jean Titelouze";
      info.born = "1563?";
      info.died = "1633";
      return info;
    case "TourjeeLE":
      info.composer = "Lizzie Tourjée";
      info.born = "1858";
      info.died = "1913";
      return info;
    case "TownerDB":
      info.composer = "Daniel B. Towner";
      info.born = "1850";
      info.died = "1919";
      return info;
    case "Traditional":
      info.composer = "Traditional";
      info.born = "";
      info.died = "";
      return info;
    case "TurpinT":
      info.composer = "Tom Turpin";
      info.born = "1871";
      info.died = "1922";
      return info;
    case "UgolinoV":
      info.composer = "Vito Ugolino";
      info.born = "";
      info.died = "";
      return info;
    case "ValentiniG":
      info.composer = "Giovanni Valentini";
      info.born = "1582";
      info.died = "1649";
      return info;
    case "ValvasensiLG":
      info.composer = "Lazaro Valvasensi";
      info.born = "1585";
      info.died = "1661";
      return info;
    case "VeliumovA":
      // This music is posted by Daniel Johnson.
      // https://www.musicarussica.com/sheet_music_pieces/cn266mc --> (1913)
      // composer = Pavel Chesnokov? (1877-1944)
      // https://musescore.com/choral/-the-great-doxology-sergei-rachmaninoff --> (1915)
      // composer = Sergei Rachmaninoff? (1873-1943)
      // I think this music is not expired.
      info.composer = "A. Veliumov";
      info.born = "20th";
      info.died = "20th";
      return info;
    case "VerdiG":
      info.composer = "Giuseppe Verdi";
      info.born = "1813";
      info.died = "1901";
      return info;
    case "VictoriaTLd":
      info.composer = "Tomás Luis de Victoria";
      info.born = "1548";
      info.died = "1611";
      return info;
    case "VinciL":
      info.composer = "Leonardo Vinci";
      info.born = "1690";
      info.died = "1730";
      return info;
    case "VitaliF":
      info.composer = "Filippo Vitali";
      info.born = "1590";
      info.died = "1654";
      return info;
    case "VivaldiA":
      info.composer = "Antonio Vivaldi";
      info.born = "1678";
      info.died = "1741";
      return info;
    case "VolkmannR":
      info.composer = "Robert Volkmann";
      info.born = "1815";
      info.died = "1883";
      return info;
    case "WadeJF":
      info.composer = "John Francis Wade";
      info.born = "1711";
      info.died = "1786";
      return info;
    case "WanhalJ":
      info.composer = "Johann Baptist Wanhal";
      info.born = "1739";
      info.died = "1813";
      return info;
    case "WeckmannM":
      info.composer = "Matthias Weckmann";
      info.born = "1616";
      info.died = "1674";
      return info;
    case "WeelkesT":
      info.composer = "Thomas Weelkes";
      info.born = "1576";
      info.died = "1623";
      return info;
    case "WernerH":
      info.composer = "Heinrich Werner";
      info.born = "1800";
      info.died = "1833";
      return info;
    case "WidorC":
      info.composer = "Charles-Marie Widor";
      info.born = "1844";
      info.died = "1937";
      return info;
    case "WilliamsR":
      info.composer = "Robert Williams";
      info.born = "1782";
      info.died = "1818";
      return info;
    case "WilliamsRH":
      info.composer = "Robert Herbert Williams";
      info.born = "1805";
      info.died = "1876";
      return info;
    case "WillisRS":
      info.composer = "Richard Storrs Willis";
      info.born = "1819";
      info.died = "1900";
      return info;
    case "WittCF":
      info.composer = "Christian Friedrich Witt";
      info.born = "1660";
      info.died = "1716";
      return info;
    case "WyethJ":
      info.composer = "John Wyeth";
      info.born = "1770";
      info.died = "1858";
      return info;
    case "Yaniewicz":
      info.composer = "Feliks Janiewicz";
      info.born = "1762";
      info.died = "1848";
      return info;
    case "ZanoniM":
      info.composer = "Michele Zanoni";
      info.born = "1964";
      info.died = "";
      return info;
    case "ZanoniM":
      info.composer = "Michele Zanoni";
      info.born = "1964";
      info.died = "";
      return info;
    default:
      console.log("composerId error: " + composerId);
      return info;
  }
}

function formatLicense(license) {
  if (license.startsWith("Creative Commons Attribution ")) {
    const version = license.split(" ").at(-1);
    return "CC-BY-" + version;
  } else if (license == "Creative Commons Attribution") {
    return "CC-BY-4.0";
  } else if (license.startsWith("Creative Commons Attribution-ShareAlike ")) {
    const version = license.split(" ").at(-1);
    return "CC-BY-SA-" + version;
  } else if (license == "Creative Commons Attribution-ShareAlike") {
    return "CC-BY-SA-4.0";
  } else {
    return license;
  }
}

let i = 1;
const inDir = Deno.realPathSync("data");
const outDir = "../../docs/mid/mutopia";
const cwd = Deno.cwd();
const db = [];
for (const rdfFile of expandGlobSync(`${inDir}/**/*.rdf`, { globstar: true })) {
  const text = Deno.readTextFileSync(rdfFile.path);
  const doc = parse(text);
  const rdf = doc.getElementsByTagName("rdf:RDF")[0];
  const desc = rdf.getElementsByTagName("rdf:Description")[0];
  const title = getValue(desc, "mp:title");
  const composerId = getValue(desc, "mp:composer");
  const composerInfo = getComposerInfo(composerId);
  const dir = dirname(rdfFile.path);
  const midFile = getValue(desc, "mp:midFile");
  const fromFile = fixLink(inDir, `${dir}/${midFile}`);
  const fileName = i.toString().padStart(4, "0");
  const ext = fromFile.split(".").at(-1);
  const toFile = `${outDir}/${fileName}.${ext}`;
  const info = {
    title: title,
    composer: composerInfo.composer,
    born: composerInfo.born,
    died: composerInfo.died,
    opus: getValue(desc, "mp:opus"),
    lyricist: getValue(desc, "mp:lyricist"),
    instruments: getValue(desc, "mp:for"),
    date: getValue(desc, "mp:date"),
    style: getValue(desc, "mp:style"),
    // metre: getValue(desc, "mp:metre"),
    arranger: getValue(desc, "mp:arranger"),
    source: getValue(desc, "mp:source"),
    license: formatLicense(getValue(desc, "mp:licence")),
    file: `mutopia/${fileName}.${ext}`,
    id: getValue(desc, "mp:id"),
    maintainer: getValue(desc, "mp:maintainer"),
    email: getValue(desc, "mp:maintainerEmail"),
    web: getValue(desc, "mp:maintainerWeb"),
  };
  if (existsSync(fromFile)) {
    if (ext == "mid") {
      Deno.copyFileSync(fromFile, toFile);
      db.push(info);
      i += 1;
    } else {
      const zip = new AdmZip(fromFile);
      zip.getEntries().forEach((zipEntry) => {
        zip.extractEntryTo(zipEntry.entryName, cwd);
        const newFileName = i.toString().padStart(4, "0");
        info.file = `mutopia/${newFileName}.mid`;
        const outFile = `${outDir}/${newFileName}.mid`;
        Deno.renameSync(zipEntry.entryName, outFile);
        db.push(Object.assign({}, info));
        i += 1;
      });
    }
  } else {
    console.log(`not found: ${i}: ${fromFile}`);
    db.push(info);
    i += 1;
  }
}
Deno.writeTextFileSync("list.json.org", JSON.stringify(db, null, "\t"));
Deno.removeSync("midi");
