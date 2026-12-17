"""Sizes on the ellipsoid."""


def area_km2(geom) -> float:
    """Area on the WGS84 ellipsoid, with sides that are straight in longitude and latitude: the outline drawn on the map."""
    import shapely
    from pyproj import Geod

    return abs(Geod(ellps="WGS84").geometry_area_perimeter(shapely.segmentize(geom, 0.1))[0]) / 1e6
